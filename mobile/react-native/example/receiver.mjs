// Local smoke test only. Discard the files and print the metadata for inspection.
import { createServer } from "node:http";
import { Readable } from "node:stream";

createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/ingest") {
    res.writeHead(404).end();
    return;
  }
  try {
    const data = await new Response(Readable.toWeb(req), { headers: req.headers }).formData();
    const part = data.get("json");
    const report = JSON.parse(typeof part === "string" ? part : await part.text());
    console.log(report.metadata, [...data.keys()]);
    res.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify({ id: "demo" }));
  } catch {
    res.writeHead(400).end();
  }
}).listen(18787, "127.0.0.1");
