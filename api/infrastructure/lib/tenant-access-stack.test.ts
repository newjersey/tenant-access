import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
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

  it("keeps sessions inside the VPC: a store only the auth Lambda invokes, and /auth/session", () => {
    const template = synth();
    const functionId = (prefix: string) =>
      Object.keys(template.findResources("AWS::Lambda::Function")).find((id) =>
        id.startsWith(prefix),
      );
    const storeId = functionId("SessionStoreFunction");
    const getSessionId = functionId("GetSessionFunction");

    const resources = template.toJSON().Resources;
    expect(resources[storeId ?? ""].Properties.VpcConfig).toBeDefined();
    expect(resources[getSessionId ?? ""].Properties.VpcConfig).toBeDefined();
    template.hasResourceProperties("AWS::IAM::Policy", {
      Roles: [{ Ref: Match.stringLikeRegexp("AuthFunctionServiceRole") }],
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: "lambda:InvokeFunction",
            Resource: Match.arrayWith([{ "Fn::GetAtt": [storeId, "Arn"] }]),
          }),
        ]),
      },
    });

    // A Lambda permission is what lets API Gateway call a function
    const invokableBy = (id: string | undefined) =>
      Object.values(template.findResources("AWS::Lambda::Permission")).filter(
        (permission) =>
          JSON.stringify(permission.Properties.FunctionName) ===
          JSON.stringify({ "Fn::GetAtt": [id, "Arn"] }),
      );
    expect(invokableBy(storeId)).toEqual([]);
    expect(invokableBy(getSessionId).length).toBeGreaterThan(0);

    const sessionMethod = Object.values(template.findResources("AWS::ApiGateway::Method")).find(
      (method) => /authsession/.test(JSON.stringify(method.Properties.ResourceId)),
    );
    expect(JSON.stringify(sessionMethod?.Properties.Integration.Uri)).toContain(getSessionId);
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
