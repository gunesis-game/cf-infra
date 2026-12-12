const plugin = {
  name: "reference-health",
  contract: 1,
  uses: ["logger"],
  schedule: "hourly",
  onRequest(request, ctx) {
    if (request.method !== "GET") return new Response("Method Not Allowed", {status:405,headers:{Allow:"GET","Cache-Control":"no-store"}});
    return Response.json({status:"ok",plugin:"reference-health",contract:1},{headers:{"Cache-Control":"no-store"}});
  },
  onSchedule(event, ctx) {
    ctx.caps.logger?.info("Reference hourly invocation");
  }
} as const;
export default plugin;
