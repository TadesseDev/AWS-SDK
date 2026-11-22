import { App } from "aws-cdk-lib";
import { GatewayStack } from "../lib/gateway-stack.ts";

const app = new App();

new GatewayStack(app, "PartnerGatewayLab", {
  // Account comes from your AWS CLI profile; region is fixed for the lab.
  env: { account: "024848469927", region: "us-east-1"},
  // env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  tags: { project: "partner-gateway-lab" }, // makes the lab easy to find in Cost Explorer
});
