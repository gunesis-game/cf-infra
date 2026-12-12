const nodeMajor = Number(process.versions.node.split(".")[0]);
const agent = process.env.npm_config_user_agent ?? "";
if (nodeMajor !== 26 || !/^pnpm\/12\./.test(agent)) {
  throw new Error("Run through pnpm 12 on Node.js 26");
}
