import health from "./reference-health/index.ts";
export default {plugins:[health],grants:{plugins:{"reference-health":{mount:"/health",grants:["logger"]}}}} as const;
