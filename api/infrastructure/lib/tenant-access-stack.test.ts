import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, it } from "vitest";
import { TenantAccessStack } from "./tenant-access-stack.js";

const ACCOUNT = "123456789012";
const REGION = "us-east-1";
const VPC_ID = "vpc-0123456789abcdef0";
const VPC_LOOKUP_KEY = `vpc-provider:account=${ACCOUNT}:filter.vpc-id=${VPC_ID}:region=${REGION}:returnAsymmetricSubnets=true`;

const VPC_LOOKUP_RESULT = {
  vpcId: VPC_ID,
  vpcCidrBlock: "10.0.0.0/16",
  availabilityZones: [],
  subnetGroups: [
    {
      name: "Private",
      type: "Private",
      subnets: [
        {
          subnetId: "subnet-0123456789abcdef0",
          availabilityZone: `${REGION}a`,
          routeTableId: "rtb-0123456789abcdef0",
          cidr: "10.0.1.0/24",
        },
        {
          subnetId: "subnet-0123456789abcdef1",
          availabilityZone: `${REGION}b`,
          routeTableId: "rtb-0123456789abcdef1",
          cidr: "10.0.2.0/24",
        },
      ],
    },
  ],
};

const synth = () =>
  Template.fromStack(
    new TenantAccessStack(
      new cdk.App({
        context: {
          "aws:cdk:bundling-stacks": [],
          [VPC_LOOKUP_KEY]: VPC_LOOKUP_RESULT,
          "@aws-cdk/core:validateAgainstDefaultRules": true,
        },
      }),
      "TestStack",
      {
        env: { account: ACCOUNT, region: REGION },
        vpcId: VPC_ID,
        inboundCidrs: ["10.0.0.0/16"],
        allowedOrigins: "https://example.com",
        apiDomain: { name: "api.example.com", certificateArn: CERT_ARN },
        amplifyAppId: "d1234abcd5678",
        alertEmail: "alerts@example.com",
        fraudReportEmails: ["staff1@example.com", "staff2@example.com"],
        auth: {
          issuer: "https://idp.example.com/",
          clientId: "client-id",
          appUrl: "https://app.example.com",
        },
      },
    ),
  );

const CERT_ARN = `arn:aws:acm:${REGION}:${ACCOUNT}:certificate/abc`;
const ENDPOINT_REF = { Ref: Match.stringLikeRegexp("ExecuteApiEndpoint") };

describe("TenantAccessStack", () => {
  it("CDK's CloudFormation schema validates (this test is necessarily slow because it loads the validator)", () => {
    synth();
  });

  it("reaches the API only through the execute-api endpoint", () => {
    const template = synth();

    template.hasResourceProperties("AWS::ApiGateway::RestApi", {
      EndpointConfiguration: { Types: ["PRIVATE"], VpcEndpointIds: [ENDPOINT_REF] },
      // Everything not arriving via that endpoint is denied outright.
      Policy: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Effect: "Deny",
            Action: "execute-api:Invoke",
            Condition: { StringNotEquals: { "aws:SourceVpce": [ENDPOINT_REF] } },
          }),
        ]),
      },
    });

    // the endpoint itself answers only OIT's subnets
    template.hasResourceProperties("AWS::EC2::SecurityGroup", {
      GroupDescription: "execute-api endpoint: HTTPS from OIT load balancer subnets only",
      SecurityGroupIngress: [
        Match.objectLike({ CidrIp: "10.0.0.0/16", IpProtocol: "tcp", FromPort: 443, ToPort: 443 }),
      ],
    });

    // proves VPC_LOOKUP_KEY still matches
    template.hasResourceProperties("AWS::Lambda::Function", {
      VpcConfig: {
        SubnetIds: ["subnet-0123456789abcdef0", "subnet-0123456789abcdef1"],
      },
    });
  });

  it("routes the custom domain to the deployed stage via the endpoint", () => {
    const template = synth();

    template.hasResourceProperties("AWS::ApiGateway::DomainNameV2", {
      DomainName: "api.example.com",
      CertificateArn: CERT_ARN,
      EndpointConfiguration: { Types: ["PRIVATE"] },
    });

    // Without the association the private domain name does not resolve at all.
    template.hasResourceProperties("AWS::ApiGateway::DomainNameAccessAssociation", {
      AccessAssociationSourceType: "VPCE",
      AccessAssociationSource: ENDPOINT_REF,
    });

    template.hasResourceProperties("AWS::ApiGateway::BasePathMappingV2", {
      RestApiId: { Ref: Match.stringLikeRegexp("NJHRCApi") },
      Stage: { Ref: Match.stringLikeRegexp("NJHRCApiDeploymentStage") },
    });
  });

  it("serves sign-in from a Lambda outside the VPC, with secrets kept out of its environment", () => {
    const template = synth();

    template.hasResourceProperties("AWS::Lambda::Function", {
      VpcConfig: Match.absent(),
      Environment: {
        Variables: Match.objectLike({
          OIDC_ISSUER: "https://idp.example.com/",
          OIDC_CLIENT_ID: "client-id",
          OIDC_REDIRECT_URI: "https://api.example.com/auth/callback",
          APP_URL: "https://app.example.com",
          AUTH_SECRET_ARN: { Ref: Match.stringLikeRegexp("AuthSecret") },
          SESSION_STORE_FUNCTION: { Ref: Match.stringLikeRegexp("SessionStoreFunction") },
          OIDC_CLIENT_SECRET: Match.absent(),
          SESSION_SECRET: Match.absent(),
        }),
      },
    });

    for (const route of ["login", "callback", "logout", "session"]) {
      template.hasResourceProperties("AWS::ApiGateway::Resource", { PathPart: route });
    }

    template.hasResourceProperties("AWS::SecretsManager::Secret", {
      SecretString: JSON.stringify({ clientSecret: "" }),
      GenerateSecretString: Match.absent(),
    });
  });

  it("emails the alert address when the Amplify 5xx alarm fires or clears", () => {
    const template = synth();
    const ALERTS_TOPIC = { Ref: Match.stringLikeRegexp("AlertsTopic") };

    template.hasResourceProperties("AWS::CloudWatch::Alarm", {
      AlarmName: "TenantAccess-Amplify-ServerErrorRate",
      AlarmActions: [ALERTS_TOPIC],
      OKActions: [ALERTS_TOPIC],
      Metrics: Match.arrayWith([
        Match.objectLike({
          MetricStat: Match.objectLike({
            Metric: Match.objectLike({ Dimensions: [{ Name: "App", Value: "d1234abcd5678" }] }),
          }),
        }),
      ]),
    });

    template.hasResourceProperties("AWS::SNS::Subscription", {
      Protocol: "email",
      Endpoint: "alerts@example.com",
      TopicArn: ALERTS_TOPIC,
    });
  });
});
