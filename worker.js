// Cloudflare Worker untuk penyimpanan R2 gratis.
// Binding R2 wajib bernama VAULT_BUCKET. Set FIREBASE_PROJECT_ID sebagai variable.
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
  "Access-Control-Allow-Headers": "Authorization,Content-Type,X-File-Name"
};
function reply(data, status=200, headers={}) {
  return new Response(JSON.stringify(data), {status, headers:{...cors,"Content-Type":"application/json",...headers}});
}
async function authenticate(request, env) {
  const header = request.headers.get("Authorization") || "";
  const token = header.startsWith("Bearer ") ? header.slice(7) : "";
  if (!token) throw new Error("unauthenticated");
  const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(token)}`);
  if (!response.ok) throw new Error("invalid-token");
  const info = await response.json();
  if (info.aud !== env.FIREBASE_PROJECT_ID || info.iss !== "https://securetoken.google.com/" + env.FIREBASE_PROJECT_ID || !info.sub) {
    throw new Error("invalid-token");
  }
  return info.sub;
}
function validateKey(key, uid) {
  if (!key || key.includes("..") || key.startsWith("/") || !key.startsWith(`vault/${uid}/`)) {
    throw new Error("forbidden");
  }
  return key;
}
export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") return new Response(null, {status:204, headers:cors});
    try {
      const uid = await authenticate(request, env);
      const url = new URL(request.url);
      if (url.pathname === "/list" && request.method === "GET") {
        const prefix = url.searchParams.get("prefix") || "";
        if (!prefix.startsWith(`vault/${uid}/`) || prefix.includes("..")) throw new Error("forbidden");
        const listed = await env.VAULT_BUCKET.list({prefix});
        return reply({files: listed.objects.map(o => ({key:o.key, name:o.key.split("/").pop(), size:o.size, contentType:o.httpMetadata?.contentType || ""}))});
      }
      if (url.pathname === "/upload" && request.method === "POST") {
        const key = validateKey(url.searchParams.get("key"), uid);
        if (Number(request.headers.get("Content-Length") || 0) > 100 * 1024 * 1024) return reply({error:"file-too-large"},413);
        const contentType = request.headers.get("Content-Type") || "application/octet-stream";
        await env.VAULT_BUCKET.put(key, request.body, {httpMetadata:{contentType}});
        return reply({ok:true});
      }
      if (url.pathname === "/file") {
        const key = validateKey(url.searchParams.get("key"), uid);
        if (request.method === "DELETE") {
          await env.VAULT_BUCKET.delete(key);
          return reply({ok:true});
        }
        if (request.method === "GET") {
          const object = await env.VAULT_BUCKET.get(key);
          if (!object) return reply({error:"not-found"},404);
          const headers = new Headers(cors);
          object.writeHttpMetadata(headers);
          headers.set("Content-Length", String(object.size));
          headers.set("Cache-Control", "private, no-store");
          return new Response(object.body, {headers});
        }
      }
      return reply({error:"not-found"},404);
    } catch (error) {
      const message = error.message || "server-error";
      const status = message === "unauthenticated" || message === "invalid-token" ? 401 : message === "forbidden" ? 403 : 400;
      return reply({error:message},status);
    }
  }
};
