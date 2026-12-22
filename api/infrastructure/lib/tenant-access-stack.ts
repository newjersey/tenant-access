import * as cdk from "aws-cdk-lib";
import * as apigateway from "aws-cdk-lib/aws-apigateway";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as ec2 from "aws-cdk-lib/aws-ec2";
import * as events from "aws-cdk-lib/aws-events";
import * as eventTargets from "aws-cdk-lib/aws-events-targets";
import * as guardduty from "aws-cdk-lib/aws-guardduty";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as destinations from "aws-cdk-lib/aws-lambda-destinations";
import * as eventSources from "aws-cdk-lib/aws-lambda-event-sources";
import { NodejsFunction } from "aws-cdk-lib/aws-lambda-nodejs";
import * as rds from "aws-cdk-lib/aws-rds";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as s3n from "aws-cdk-lib/aws-s3-notifications";
import * as scheduler from "aws-cdk-lib/aws-scheduler";
import * as schedulerTargets from "aws-cdk-lib/aws-scheduler-targets";
import * as secretsmanager from "aws-cdk-lib/aws-secretsmanager";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subscriptions from "aws-cdk-lib/aws-sns-subscriptions";
import * as sqs from "aws-cdk-lib/aws-sqs";
import type { Construct } from "constructs";

export interface TenantAccessStackProps extends cdk.StackProps {
  readonly vpcId: string;
  readonly inboundCidrs: string[];
  readonly allowedOrigins: string;
  readonly apiDomain: { readonly name: string; readonly certificateArn: string };
  readonly amplifyAppId: string;
  readonly alertEmail: string;
  readonly fraudReportEmails: string[];
  readonly auth: { readonly issuer: string; readonly clientId: string; readonly appUrl: string };
}

export class TenantAccessStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: TenantAccessStackProps) {
    super(scope, id, props);

    // S3 bucket for scraped data
    const dataBucket = new s3.Bucket(this, "ScrapedDataBucket", {
      versioned: false,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      lifecycleRules: [
        { id: "expire-raw-html", prefix: "raw/", expiration: cdk.Duration.days(7) },
        { id: "expire-parsed-json", prefix: "parsed/", expiration: cdk.Duration.days(90) },
        { id: "expire-details-json", prefix: "details/", expiration: cdk.Duration.days(90) },
        { id: "expire-geocode-json", prefix: "geocode/", expiration: cdk.Duration.days(90) },
        {
          id: "expire-geocode-requests-json",
          prefix: "geocode-requests/",
          expiration: cdk.Duration.days(90),
        },
        { id: "expire-query-results", prefix: "query-results/", expiration: cdk.Duration.days(7) },
        {
          id: "abort-incomplete-uploads",
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const imagesBucket = new s3.Bucket(this, "ListingImagesBucket", {
      versioned: false,
      encryption: s3.BucketEncryption.S3_MANAGED,
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      eventBridgeEnabled: true,
      lifecycleRules: [
        {
          id: "abort-incomplete-uploads",
          abortIncompleteMultipartUploadAfter: cdk.Duration.days(1),
        },
        {
          id: "expire-quarantine",
          prefix: "quarantine/",
          expiration: cdk.Duration.days(1),
        },
      ],
      removalPolicy: cdk.RemovalPolicy.RETAIN,
    });

    const vpc = ec2.Vpc.fromLookup(this, "ExistingVPC", {
      vpcId: props.vpcId,
    });

    vpc.addGatewayEndpoint("S3Endpoint", {
      service: ec2.GatewayVpcEndpointAwsService.S3,
    });

    vpc.addInterfaceEndpoint("SqsEndpoint", {
      service: ec2.InterfaceVpcEndpointAwsService.SQS,
      privateDnsEnabled: true,
    });

    vpc.addInterfaceEndpoint("SecretsManagerEndpoint", {
      service: ec2.InterfaceVpcEndpointAwsService.SECRETS_MANAGER,
      privateDnsEnabled: true,
    });

    const executeApiSecurityGroup = new ec2.SecurityGroup(this, "ExecuteApiEndpointSg", {
      vpc,
      description: "execute-api endpoint: HTTPS from OIT load balancer subnets only",
      allowAllOutbound: false,
    });

    for (const cidr of props.inboundCidrs) {
      executeApiSecurityGroup.addIngressRule(
        ec2.Peer.ipv4(cidr),
        ec2.Port.tcp(443),
        "permitted inbound subnet",
      );
    }

    // The private API is reachable only through this endpoint. Private DNS lets
    // in-VPC callers use the normal execute-api hostname; nothing in this stack
    // calls a public API Gateway, so claiming *.execute-api here is safe.
    const executeApiEndpoint = vpc.addInterfaceEndpoint("ExecuteApiEndpoint", {
      service: ec2.InterfaceVpcEndpointAwsService.APIGATEWAY,
      privateDnsEnabled: true,
      securityGroups: [executeApiSecurityGroup],
      open: false,
    });

    // Security group for RDS
    const dbSecurityGroup = new ec2.SecurityGroup(this, "DatabaseSecurityGroup", {
      vpc,
      description: "Security group for tenant access database",
      allowAllOutbound: true,
    });

    // Allow inbound from Lambda
    dbSecurityGroup.addIngressRule(
      ec2.Peer.ipv4(vpc.vpcCidrBlock),
      ec2.Port.tcp(5432),
      "Allow PostgreSQL access from VPC",
    );

    // Database credentials (stored in Secrets Manager)
    const dbCredentials = new secretsmanager.Secret(this, "DBCredentials", {
      generateSecretString: {
        secretStringTemplate: JSON.stringify({ username: "tenantadmin" }),
        generateStringKey: "password",
        excludePunctuation: true,
        includeSpace: false,
      },
    });

    // RDS PostgreSQL instance
    const database = new rds.DatabaseInstance(this, "ListingsDatabase", {
      engine: rds.DatabaseInstanceEngine.postgres({
        version: rds.PostgresEngineVersion.VER_16,
      }),
      instanceType: ec2.InstanceType.of(ec2.InstanceClass.T4G, ec2.InstanceSize.MICRO),
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS, // Use existing private subnets
      },
      securityGroups: [dbSecurityGroup],
      credentials: rds.Credentials.fromSecret(dbCredentials),
      databaseName: "tenantaccess",
      allocatedStorage: 20,
      maxAllocatedStorage: 100,
      storageType: rds.StorageType.GP3,
      storageEncrypted: true,
      backupRetention: cdk.Duration.days(7),
      deleteAutomatedBackups: true,
      removalPolicy: cdk.RemovalPolicy.SNAPSHOT, // Take snapshot when deleting
      publiclyAccessible: false,
    });

    // TODO: trigger this automatically, probably with Custom Resource
    // Migration Lambda (in VPC, bundles migrations/)
    const migrationLambda = new NodejsFunction(this, "MigrationFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/migration-runner.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
        commandHooks: {
          beforeBundling: () => [],
          afterBundling: (inputDir: string, outputDir: string) => [
            `cp -r ${inputDir}/api/migrations ${outputDir}/`,
          ],
          beforeInstall: () => [],
        },
      },
    });

    // Grant permissions
    database.connections.allowFrom(migrationLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(migrationLambda);

    const scrapeLambda = new NodejsFunction(this, "ScrapeListingsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/scrape-listings.ts",
      handler: "handler",
      timeout: cdk.Duration.minutes(5),
      memorySize: 512,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        RAW_PREFIX: "raw/",
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-s3", "@aws-sdk/lib-storage"],
        externalModules: ["aws-sdk"],
      },
    });

    dataBucket.grantPut(scrapeLambda, "raw/*");

    const parseLambda = new NodejsFunction(this, "ParseListingsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/parse-listings.ts",
      handler: "handler",
      timeout: cdk.Duration.minutes(15),
      memorySize: 2048,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        PARSED_PREFIX: "parsed/",
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-s3", "@aws-sdk/lib-storage"],
        externalModules: ["aws-sdk"],
      },
    });

    dataBucket.grantRead(parseLambda, "raw/*");
    dataBucket.grantPut(parseLambda, "parsed/*");

    // Update Listings Lambda (in VPC)
    const updateLambda = new NodejsFunction(this, "UpdateListingsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/update-listings.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.minutes(15),
      memorySize: 512,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
      },
      bundling: {
        nodeModules: [
          "pg",
          "@aws-sdk/client-s3",
          "@aws-sdk/client-sqs",
          "@aws-sdk/client-secrets-manager",
        ],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    dataBucket.grantRead(updateLambda, "parsed/*");
    dataBucket.grantPut(updateLambda, "geocode-requests/*");
    updateLambda.addEnvironment("BUCKET_NAME", dataBucket.bucketName);
    database.connections.allowFrom(updateLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(updateLambda);

    const detailsDlq = new sqs.Queue(this, "ScrapeDetailsDlq", {
      enforceSSL: true,
      retentionPeriod: cdk.Duration.days(14),
    });

    const detailsQueue = new sqs.Queue(this, "ScrapeDetailsQueue", {
      enforceSSL: true,
      visibilityTimeout: cdk.Duration.minutes(18),
      retentionPeriod: cdk.Duration.days(4),
      deadLetterQueue: { queue: detailsDlq, maxReceiveCount: 10 },
    });

    const scrapeDetailsLambda = new NodejsFunction(this, "ScrapeDetailsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/scrape-details.ts",
      handler: "handler",
      timeout: cdk.Duration.minutes(3),
      memorySize: 512,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        DETAILS_PREFIX: "details/",
        IMAGES_BUCKET_NAME: imagesBucket.bucketName,
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-s3"],
        externalModules: ["aws-sdk"],
      },
    });

    scrapeDetailsLambda.addEventSource(
      new eventSources.SqsEventSource(detailsQueue, {
        batchSize: 1,
        maxConcurrency: 2,
      }),
    );

    imagesBucket.grantPut(scrapeDetailsLambda, "photos/*");
    dataBucket.grantPut(scrapeDetailsLambda, "details/*");

    const updateDetailsLambda = new NodejsFunction(this, "UpdateDetailsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/update-details.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.minutes(1),
      memorySize: 512,
      reservedConcurrentExecutions: 5,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-s3", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    dataBucket.grantRead(updateDetailsLambda, "details/*");
    database.connections.allowFrom(updateDetailsLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(updateDetailsLambda);

    detailsQueue.grantSendMessages(updateLambda);
    updateLambda.addEnvironment("DETAILS_QUEUE_URL", detailsQueue.queueUrl);

    const geocodeListingLambda = new NodejsFunction(this, "GeocodeListingFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/geocode-listing.ts",
      handler: "handler",
      timeout: cdk.Duration.minutes(15),
      memorySize: 256,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        GEOCODE_PREFIX: "geocode/",
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-s3"],
        externalModules: ["aws-sdk"],
      },
    });

    dataBucket.grantRead(geocodeListingLambda, "geocode-requests/*");
    dataBucket.grantPut(geocodeListingLambda, "geocode/*");

    const updateGeocodesLambda = new NodejsFunction(this, "UpdateGeocodesFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/update-geocodes.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.minutes(1),
      memorySize: 512,
      reservedConcurrentExecutions: 5,
      environment: {
        BUCKET_NAME: dataBucket.bucketName,
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-s3", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    dataBucket.grantRead(updateGeocodesLambda, "geocode/*");
    database.connections.allowFrom(updateGeocodesLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(updateGeocodesLambda);

    const debugQueryLambda = new NodejsFunction(this, "DebugQueryFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/debug-query.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.minutes(1),
      memorySize: 1024,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        BUCKET_NAME: dataBucket.bucketName,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-s3", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    dataBucket.grantPut(debugQueryLambda, "query-results/*");
    database.connections.allowFrom(debugQueryLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(debugQueryLambda);

    const searchLambda = new NodejsFunction(this, "SearchListingsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/search-listings.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        ALLOWED_ORIGINS: props.allowedOrigins,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(searchLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(searchLambda);

    const getListingLambda = new NodejsFunction(this, "GetListingFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/get-listing.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        ALLOWED_ORIGINS: props.allowedOrigins,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(getListingLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(getListingLambda);

    // Starts and ends sessions. No API route: only the auth Lambda invokes it.
    const sessionStoreLambda = new NodejsFunction(this, "SessionStoreFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/session-store.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(sessionStoreLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(sessionStoreLambda);

    // Serves /auth/session
    const getSessionLambda = new NodejsFunction(this, "GetSessionFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/get-session.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        ALLOWED_ORIGINS: props.allowedOrigins,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(getSessionLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(getSessionLambda);

    // Serves /manager/listings (GET, POST) and /manager/listings/{uid} (GET, PUT, PATCH, DELETE)
    const managerListingsLambda = new NodejsFunction(this, "ManagerListingsFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/manager-listings.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(10),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        ALLOWED_ORIGINS: props.allowedOrigins,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(managerListingsLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(managerListingsLambda);

    // Serves POST /manager/listings/{uid}/photos and DELETE /manager/listings/{uid}/photos/{file}
    const managerPhotosLambda = new NodejsFunction(this, "ManagerListingPhotosFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/manager-listing-photos.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(15),
      memorySize: 1024,
      reservedConcurrentExecutions: 5,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        ALLOWED_ORIGINS: props.allowedOrigins,
        IMAGES_BUCKET_NAME: imagesBucket.bucketName,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager", "@aws-sdk/client-s3"],
        externalModules: ["aws-sdk", "pg-native"],
      },
    });

    database.connections.allowFrom(managerPhotosLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(managerPhotosLambda);
    imagesBucket.grantPut(managerPhotosLambda, "quarantine/*");
    imagesBucket.grantDelete(managerPhotosLambda, "photos/*");
    managerPhotosLambda.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["s3:ListBucket"],
        resources: [imagesBucket.bucketArn],
        conditions: { StringLike: { "s3:prefix": "quarantine/*" } },
      }),
    );

    const photoProcessorLambda = new NodejsFunction(this, "ProcessListingPhotoFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/process-listing-photo.ts",
      handler: "handler",
      vpc,
      vpcSubnets: {
        subnetType: ec2.SubnetType.PRIVATE_WITH_EGRESS,
      },
      timeout: cdk.Duration.seconds(60),
      memorySize: 2048,
      reservedConcurrentExecutions: 5,
      environment: {
        DB_HOST: database.instanceEndpoint.hostname,
        DB_SECRET_ARN: dbCredentials.secretArn,
        IMAGES_BUCKET_NAME: imagesBucket.bucketName,
      },
      bundling: {
        nodeModules: ["pg", "@aws-sdk/client-secrets-manager", "@aws-sdk/client-s3", "sharp"],
        externalModules: ["aws-sdk", "pg-native"],
        environment: { npm_config_os: "linux", npm_config_cpu: "x64", npm_config_libc: "glibc" },
      },
    });

    database.connections.allowFrom(photoProcessorLambda, ec2.Port.tcp(5432));
    dbCredentials.grantRead(photoProcessorLambda);
    imagesBucket.grantRead(photoProcessorLambda, "quarantine/*");
    imagesBucket.grantDelete(photoProcessorLambda, "quarantine/*");
    imagesBucket.grantPut(photoProcessorLambda, "photos/*");
    imagesBucket.grantDelete(photoProcessorLambda, "photos/*");

    // clientSecret comes from the ProfileNJ registration and is filled in by hand
    const authSecret = new secretsmanager.Secret(this, "AuthSecret", {
      description: "ProfileNJ OIDC client secret",
      secretObjectValue: { clientSecret: cdk.SecretValue.unsafePlainText("") },
    });

    // Outside the VPC on purpose: it needs to reach ProfileNJ, the VPC has no NAT gateway,
    // invokes the session store lambda for db access
    const authLambda = new NodejsFunction(this, "AuthFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/auth.ts",
      handler: "handler",
      timeout: cdk.Duration.seconds(20),
      memorySize: 512,
      reservedConcurrentExecutions: 10,
      environment: {
        OIDC_ISSUER: props.auth.issuer,
        OIDC_CLIENT_ID: props.auth.clientId,
        OIDC_REDIRECT_URI: `https://${props.apiDomain.name}/auth/callback`,
        APP_URL: props.auth.appUrl,
        AUTH_SECRET_ARN: authSecret.secretArn,
        SESSION_STORE_FUNCTION: sessionStoreLambda.functionName,
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-lambda", "@aws-sdk/client-secrets-manager"],
        externalModules: ["aws-sdk"],
      },
    });

    authSecret.grantRead(authLambda);
    sessionStoreLambda.grantInvoke(authLambda);

    // TODO: sns is only for fraud reports mvp - revisit with complete dashboard
    const fraudReportsTopic = new sns.Topic(this, "FraudReportsTopic", {
      displayName: "Tenant Access fraud reports",
    });
    for (const email of props.fraudReportEmails) {
      fraudReportsTopic.addSubscription(new subscriptions.EmailSubscription(email));
    }

    const reportListingLambda = new NodejsFunction(this, "ReportListingFunction", {
      runtime: lambda.Runtime.NODEJS_24_X,
      entry: "src/lambda/report-listing.ts",
      handler: "handler",
      timeout: cdk.Duration.seconds(10),
      memorySize: 256,
      reservedConcurrentExecutions: 2,
      environment: {
        REPORTS_TOPIC_ARN: fraudReportsTopic.topicArn,
        APP_URL: props.auth.appUrl,
        ALLOWED_ORIGINS: props.allowedOrigins,
      },
      bundling: {
        nodeModules: ["@aws-sdk/client-sns"],
        externalModules: ["aws-sdk"],
      },
    });

    fraudReportsTopic.grantPublish(reportListingLambda);

    // Requests only arrive from OIT's load balancer
    const njHRCApi = new apigateway.RestApi(this, "NJHRCApi", {
      description: "Private API (listings search, listing photos, accounts, more)",
      binaryMediaTypes: ["image/*"],
      endpointConfiguration: {
        types: [apigateway.EndpointType.PRIVATE],
        vpcEndpoints: [executeApiEndpoint],
      },
      deployOptions: {
        throttlingRateLimit: 50,
        throttlingBurstLimit: 100,
        methodOptions: {
          "/listings/{uid}/reports/POST": { throttlingRateLimit: 1, throttlingBurstLimit: 5 },
        },
      },
    });

    // Resource policy denying every caller that did not arrive via the endpoint.
    njHRCApi.grantInvokeFromVpcEndpointsOnly([executeApiEndpoint]);

    // OIT's load balancer forwards the client's Host header, and a private API will
    // not answer to an arbitrary name. Registering the name as a private custom
    // domain and associating it with the endpoint is what makes it route.
    const apiDomain = new apigateway.CfnDomainNameV2(this, "ApiDomainName", {
      domainName: props.apiDomain.name,
      certificateArn: props.apiDomain.certificateArn,
      endpointConfiguration: { types: ["PRIVATE"] },
      securityPolicy: "TLS_1_2",
      policy: {
        Version: "2012-10-17",
        Statement: [
          {
            Effect: "Allow",
            Principal: "*",
            Action: "execute-api:Invoke",
            Resource: "*",
            Condition: {
              StringEquals: { "aws:SourceVpce": executeApiEndpoint.vpcEndpointId },
            },
          },
        ],
      },
    });

    new apigateway.CfnDomainNameAccessAssociation(this, "ApiDomainAccessAssociation", {
      domainNameArn: apiDomain.attrDomainNameArn,
      accessAssociationSource: executeApiEndpoint.vpcEndpointId,
      accessAssociationSourceType: "VPCE",
    });

    new apigateway.CfnBasePathMappingV2(this, "ApiDomainBasePathMapping", {
      domainNameArn: apiDomain.attrDomainNameArn,
      restApiId: njHRCApi.restApiId,
      stage: njHRCApi.deploymentStage.stageName,
    });

    new cdk.CfnOutput(this, "ApiCustomDomainUrl", {
      value: `https://${props.apiDomain.name}/listings/search`,
      description: "Custom-domain form -- use this once DNS points at the endpoint",
    });

    const listingsResource = njHRCApi.root.addResource("listings");

    listingsResource
      .addResource("search")
      .addMethod("GET", new apigateway.LambdaIntegration(searchLambda));

    const listingResource = listingsResource.addResource("{uid}");
    listingResource.addMethod("GET", new apigateway.LambdaIntegration(getListingLambda));

    listingResource
      .addResource("reports", {
        defaultCorsPreflightOptions: {
          allowOrigins: props.allowedOrigins.split(",").map((origin) => origin.trim()),
          allowHeaders: ["Content-Type"],
          allowMethods: ["POST"],
        },
      })
      .addMethod("POST", new apigateway.LambdaIntegration(reportListingLambda));

    // ProfileNJ sends the browser back to /auth/callback, registered as allowed_callback_urls
    const authResource = njHRCApi.root.addResource("auth");
    const authIntegration = new apigateway.LambdaIntegration(authLambda);
    for (const route of ["login", "callback", "logout"]) {
      authResource.addResource(route).addMethod("GET", authIntegration);
    }
    authResource
      .addResource("session")
      .addMethod("GET", new apigateway.LambdaIntegration(getSessionLambda));

    const managerCors = {
      allowOrigins: props.allowedOrigins.split(",").map((origin) => origin.trim()),
      allowHeaders: ["Content-Type"],
      allowCredentials: true,
    };
    const managerListingsResource = njHRCApi.root.addResource("manager").addResource("listings", {
      defaultCorsPreflightOptions: { ...managerCors, allowMethods: ["GET", "POST"] },
    });
    const managerListingsIntegration = new apigateway.LambdaIntegration(managerListingsLambda);
    managerListingsResource.addMethod("GET", managerListingsIntegration);
    managerListingsResource.addMethod("POST", managerListingsIntegration);

    const managerListingResource = managerListingsResource.addResource("{uid}", {
      defaultCorsPreflightOptions: {
        ...managerCors,
        allowMethods: ["GET", "PUT", "PATCH", "DELETE"],
      },
    });
    managerListingResource.addMethod("GET", managerListingsIntegration);
    managerListingResource.addMethod("PUT", managerListingsIntegration);
    managerListingResource.addMethod("PATCH", managerListingsIntegration);
    managerListingResource.addMethod("DELETE", managerListingsIntegration);

    const managerPhotosIntegration = new apigateway.LambdaIntegration(managerPhotosLambda);
    const managerPhotosResource = managerListingResource.addResource("photos", {
      defaultCorsPreflightOptions: { ...managerCors, allowMethods: ["POST"] },
    });
    managerPhotosResource.addMethod("POST", managerPhotosIntegration);
    managerPhotosResource
      .addResource("{file}", {
        defaultCorsPreflightOptions: { ...managerCors, allowMethods: ["DELETE"] },
      })
      .addMethod("DELETE", managerPhotosIntegration);

    const photosRole = new iam.Role(this, "PhotosIntegrationRole", {
      assumedBy: new iam.ServicePrincipal("apigateway.amazonaws.com"),
      description: "Lets the private API read listing photos out of S3",
    });

    imagesBucket.grantRead(photosRole, "photos/*");

    // photo_keys are always photos/<uid>/<file>, so two fixed segments needed
    const photosIntegration = new apigateway.AwsIntegration({
      service: "s3",
      region: this.region,
      integrationHttpMethod: "GET",
      path: `${imagesBucket.bucketName}/photos/{uid}/{file}`,
      options: {
        credentialsRole: photosRole,
        requestParameters: {
          "integration.request.path.uid": "method.request.path.uid",
          "integration.request.path.file": "method.request.path.file",
        },
        integrationResponses: [
          {
            statusCode: "200",
            responseParameters: {
              "method.response.header.Content-Type": "integration.response.header.Content-Type",
              "method.response.header.Cache-Control": "'public, max-age=86400'",
              "method.response.header.X-Content-Type-Options": "'nosniff'",
            },
          },
          { statusCode: "404", selectionPattern: "4\\d{2}" },
          { statusCode: "500", selectionPattern: "5\\d{2}" },
        ],
      },
    });

    njHRCApi.root
      .addResource("photos")
      .addResource("{uid}")
      .addResource("{file}")
      .addMethod("GET", photosIntegration, {
        requestParameters: {
          "method.request.path.uid": true,
          "method.request.path.file": true,
        },
        methodResponses: [
          {
            statusCode: "200",
            responseParameters: {
              "method.response.header.Content-Type": true,
              "method.response.header.Cache-Control": true,
              "method.response.header.X-Content-Type-Options": true,
            },
          },
          { statusCode: "404" },
          { statusCode: "500" },
        ],
      });

    const alertsTopic = new sns.Topic(this, "AlertsTopic", {
      displayName: "Tenant Access alerts",
    });

    alertsTopic.addSubscription(new subscriptions.EmailSubscription(props.alertEmail));

    const apiServerErrorAlarm = njHRCApi
      .metricServerError({ statistic: "Sum", period: cdk.Duration.minutes(5) })
      .createAlarm(this, "ApiServerErrorAlarm", {
        alarmName: "TenantAccess-Api-ServerErrors",
        alarmDescription: "The private API returned a 5xx, so someone hit an error.",
        threshold: 1,
        evaluationPeriods: 1,
        comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      });

    apiServerErrorAlarm.addAlarmAction(new cwActions.SnsAction(alertsTopic));
    apiServerErrorAlarm.addOkAction(new cwActions.SnsAction(alertsTopic));

    const amplifyAppId = props.amplifyAppId;
    const amplifyMetric = (metricName: string) =>
      new cloudwatch.Metric({
        namespace: "AWS/AmplifyHosting",
        metricName,
        dimensionsMap: { App: amplifyAppId },
        statistic: "Sum",
        period: cdk.Duration.minutes(5),
      });

    const amplifyServerErrorRate = new cloudwatch.MathExpression({
      expression: "IF(requests >= 20, 100 * serverErrors / requests, 0)",
      usingMetrics: {
        requests: amplifyMetric("Requests"),
        serverErrors: amplifyMetric("5xxErrors"),
      },
      period: cdk.Duration.minutes(5),
      label: "Amplify 5xx rate (quiet periods ignored)",
    });

    const amplifyServerErrorAlarm = new cloudwatch.Alarm(this, "AmplifyServerErrorRateAlarm", {
      alarmName: "TenantAccess-Amplify-ServerErrorRate",
      alarmDescription:
        "5xx rate on the Amplify-hosted frontend stayed above 5% for fifteen minutes.",
      metric: amplifyServerErrorRate,
      threshold: 5,
      evaluationPeriods: 3, // 3 x 5min
      comparisonOperator: cloudwatch.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
      treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
    });

    amplifyServerErrorAlarm.addAlarmAction(new cwActions.SnsAction(alertsTopic));
    amplifyServerErrorAlarm.addOkAction(new cwActions.SnsAction(alertsTopic));

    const alertsDestination = new destinations.SnsDestination(alertsTopic);

    // todo: once stable, add scrapeDetailsLambda and updateDetailsLambda
    for (const fn of [
      scrapeLambda,
      parseLambda,
      updateLambda,
      geocodeListingLambda,
      updateGeocodesLambda,
      photoProcessorLambda,
    ]) {
      fn.configureAsyncInvoke({ onFailure: alertsDestination });
    }

    const managedScanRuleArn = this.formatArn({
      service: "events",
      resource: "rule",
      resourceName: "DO-NOT-DELETE-AmazonGuardDutyMalwareProtectionS3*",
    });

    const validationObjectArn = imagesBucket.arnForObjects(
      "malware-protection-resource-validation-object",
    );
    const malwareScanRole = new iam.Role(this, "MalwareProtectionRole", {
      assumedBy: new iam.ServicePrincipal("malware-protection-plan.guardduty.amazonaws.com"),
      description: "Lets GuardDuty scan and tag uploads in the images bucket's quarantine/",
      inlinePolicies: {
        MalwareProtection: new iam.PolicyDocument({
          statements: [
            new iam.PolicyStatement({
              actions: [
                "events:PutRule",
                "events:DeleteRule",
                "events:PutTargets",
                "events:RemoveTargets",
              ],
              resources: [managedScanRuleArn],
              conditions: {
                StringLike: {
                  "events:ManagedBy": "malware-protection-plan.guardduty.amazonaws.com",
                },
              },
            }),
            new iam.PolicyStatement({
              actions: ["events:DescribeRule", "events:ListTargetsByRule"],
              resources: [managedScanRuleArn],
            }),
            new iam.PolicyStatement({
              actions: ["s3:PutBucketNotification", "s3:GetBucketNotification", "s3:ListBucket"],
              resources: [imagesBucket.bucketArn],
            }),
            new iam.PolicyStatement({
              actions: ["s3:PutObject"],
              resources: [validationObjectArn],
            }),
            new iam.PolicyStatement({
              actions: [
                "s3:GetObject",
                "s3:GetObjectVersion",
                "s3:PutObjectTagging",
                "s3:GetObjectTagging",
                "s3:PutObjectVersionTagging",
                "s3:GetObjectVersionTagging",
              ],
              resources: [imagesBucket.arnForObjects("quarantine/*"), validationObjectArn],
            }),
          ],
        }),
      },
    });

    const malwareProtection = new guardduty.CfnMalwareProtectionPlan(
      this,
      "QuarantineMalwareProtection",
      {
        role: malwareScanRole.roleArn,
        protectedResource: {
          s3Bucket: { bucketName: imagesBucket.bucketName, objectPrefixes: ["quarantine/"] },
        },
        actions: { tagging: { status: "ENABLED" } },
      },
    );

    const scanResults = {
      source: ["aws.guardduty"],
      detailType: ["GuardDuty Malware Protection Object Scan Result"],
    };

    new events.Rule(this, "PublishScannedPhotosRule", {
      description:
        "Hands every quarantine scan result to the processor, which publishes or deletes",
      eventPattern: {
        ...scanResults,
        detail: { s3ObjectDetails: { bucketName: [imagesBucket.bucketName] } },
      },
      targets: [new eventTargets.LambdaFunction(photoProcessorLambda)],
    });

    new events.Rule(this, "RejectedUploadAlertsRule", {
      description: "Emails the alert address when a scan rejects an upload",
      eventPattern: {
        ...scanResults,
        detail: {
          s3ObjectDetails: { bucketName: [imagesBucket.bucketName] },
          scanResultDetails: { scanResultStatus: events.Match.anythingBut("NO_THREATS_FOUND") },
        },
      },
      targets: [
        new eventTargets.SnsTopic(alertsTopic, {
          message: events.RuleTargetInput.fromText(
            `GuardDuty rejected listing photo upload ${events.EventField.fromPath(
              "$.detail.s3ObjectDetails.objectKey",
            )}: ${events.EventField.fromPath("$.detail.scanResultDetails.scanResultStatus")}`,
          ),
        }),
      ],
    });

    new events.Rule(this, "MalwareProtectionStatusAlertsRule", {
      description: "Emails the alert address when GuardDuty can't protect the images bucket",
      eventPattern: {
        source: ["aws.guardduty"],
        detailType: [
          ...events.Match.equalsIgnoreCase("GuardDuty Malware Protection Resource Status Warning"),
          ...events.Match.equalsIgnoreCase("GuardDuty Malware Protection Resource Status Error"),
        ],
        resources: [malwareProtection.attrArn],
      },
      targets: [new eventTargets.SnsTopic(alertsTopic)],
    });

    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(parseLambda),
      { prefix: "raw/", suffix: ".html" },
    );

    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(updateLambda),
      { prefix: "parsed/", suffix: "listings.json" },
    );

    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(updateDetailsLambda),
      { prefix: "details/", suffix: ".json" },
    );

    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(geocodeListingLambda),
      { prefix: "geocode-requests/", suffix: ".json" },
    );

    dataBucket.addEventNotification(
      s3.EventType.OBJECT_CREATED,
      new s3n.LambdaDestination(updateGeocodesLambda),
      { prefix: "geocode/", suffix: ".json" },
    );

    new scheduler.Schedule(this, "NightlyScrapeSchedule", {
      schedule: scheduler.ScheduleExpression.cron({
        minute: "0",
        hour: "0",
        day: "*",
        month: "*",
        timeZone: cdk.TimeZone.AMERICA_NEW_YORK,
      }),
      target: new schedulerTargets.LambdaInvoke(scrapeLambda),
      description: "Nightly myhousingsearch.com scrape at midnight Eastern",
    });

    new cdk.CfnOutput(this, "BucketName", {
      value: dataBucket.bucketName,
      description: "S3 bucket for scraped listings data",
    });

    new cdk.CfnOutput(this, "DatabaseEndpoint", {
      value: database.instanceEndpoint.hostname,
      description: "RDS PostgreSQL endpoint",
    });

    new cdk.CfnOutput(this, "DatabasePort", {
      value: database.instanceEndpoint.port.toString(),
      description: "RDS PostgreSQL port",
    });

    new cdk.CfnOutput(this, "DatabaseName", {
      value: "tenantaccess",
      description: "Database name",
    });

    new cdk.CfnOutput(this, "AuthSecretArn", {
      value: authSecret.secretArn,
      description: "Set clientSecret here to the ProfileNJ client secret after the first deploy",
    });

    new cdk.CfnOutput(this, "DatabaseSecretArn", {
      value: dbCredentials.secretArn,
      description: "ARN of secret containing database credentials",
    });

    new cdk.CfnOutput(this, "MigrationLambdaName", {
      value: migrationLambda.functionName,
      description: "Name of migration Lambda function",
    });

    new cdk.CfnOutput(this, "UpdateListingsLambdaName", {
      value: updateLambda.functionName,
      description: "Name of update-listings Lambda function",
    });

    new cdk.CfnOutput(this, "DebugQueryLambdaName", {
      value: debugQueryLambda.functionName,
      description: "Read-only SQL for debugging; invoke only",
    });

    new cdk.CfnOutput(this, "ScrapeListingsLambdaName", {
      value: scrapeLambda.functionName,
      description: "Name of scrape-listings Lambda function",
    });

    new cdk.CfnOutput(this, "SearchApiUrl", {
      value: `${njHRCApi.url}listings/search`,
      description: "Private search endpoint -- resolves only where execute-api private DNS applies",
    });

    new cdk.CfnOutput(this, "SearchApiVpceUrl", {
      value: `https://${njHRCApi.restApiId}-${executeApiEndpoint.vpcEndpointId}.execute-api.${this.region}.amazonaws.com/${njHRCApi.deploymentStage.stageName}/listings/search`,
      description: "Endpoint-specific form of the same route -- no private hosted zone needed",
    });

    new cdk.CfnOutput(this, "SearchApiId", {
      value: njHRCApi.restApiId,
      description: "REST API id -- OIT needs it to route (Host or x-apigw-api-id)",
    });

    new cdk.CfnOutput(this, "ExecuteApiVpcEndpointId", {
      value: executeApiEndpoint.vpcEndpointId,
      description: "execute-api interface endpoint -- the only route in to the private API",
    });

    new cdk.CfnOutput(this, "ExecuteApiVpcEndpointDnsNames", {
      value: cdk.Fn.join(", ", executeApiEndpoint.vpcEndpointDnsEntries),
      description: "hostedZoneId:dnsName per entry -- hand OIT the *.vpce.amazonaws.com name",
    });

    new cdk.CfnOutput(this, "ExecuteApiVpcEndpointEnis", {
      value: cdk.Fn.join(", ", executeApiEndpoint.vpcEndpointNetworkInterfaceIds),
      description: "ENIs holding the endpoint's private IPs -- for OIT firewall rules",
    });

    new cdk.CfnOutput(this, "AlertsTopicArn", {
      value: alertsTopic.topicArn,
      description: "SNS topic for alerts -- subscribe the Slack channel email address to it",
    });

    new cdk.CfnOutput(this, "ImagesBaseUrl", {
      value: njHRCApi.url.replace(/\/$/, ""),
      description: "Prefix for photo_keys: <base>/photos/<uid>/<id>.jpg",
    });

    new cdk.CfnOutput(this, "ScrapeDetailsQueueUrl", {
      value: detailsQueue.queueUrl,
      description: 'Detail-scrape work queue -- send {"uid": N} to re-scrape one listing',
    });
  }
}
