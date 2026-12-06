import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = Number(process.env.PORT || 10000);
const VERSION = "4.0.0";
const TIMEOUT_MS = 30000;

app.disable("x-powered-by");
app.use(express.json({ limit: "1mb" }));
app.use(express.static(__dirname, { index: false, maxAge: "1h" }));

function key(value) {
  const cleaned = String(value ?? "").trim().replace(/^["']|["']$/g, "").trim();
  return cleaned || "";
}

const PROVIDERS = {
  groq: {
    name: "Groq",
    key: key(process.env.GROQ_API_KEY),
    model: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    modelsEndpoint: "https://api.groq.com/openai/v1/models",
    kind: "openai"
  },
  gemini: {
    name: "Gemini",
    key: key(process.env.GEMINI_API_KEY),
    model: process.env.GEMINI_MODEL || "gemini-2.5-flash",
    endpoint: "https://generativelanguage.googleapis.com/v1beta",
    kind: "gemini"
  },
  openai: {
    name: "OpenAI",
    key: key(process.env.OPENAI_API_KEY),
    model: process.env.OPENAI_MODEL || "gpt-4.1-mini",
    endpoint: "https://api.openai.com/v1/chat/completions",
    modelsEndpoint: "https://api.openai.com/v1/models",
    kind: "openai"
  },
  anthropic: {
    name: "Claude",
    key: key(process.env.ANTHROPIC_API_KEY),
    model: process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest",
    endpoint: "https://api.anthropic.com/v1/messages",
    kind: "anthropic"
  },
  openrouter: {
    name: "OpenRouter",
    key: key(process.env.OPENROUTER_API_KEY),
    model: process.env.OPENROUTER_MODEL || "openrouter/auto",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    modelsEndpoint: "https://openrouter.ai/api/v1/models",
    kind: "openai"
  },
  deepseek: {
    name: "DeepSeek",
    key: key(process.env.DEEPSEEK_API_KEY),
    model: process.env.DEEPSEEK_MODEL || "deepseek-chat",
    endpoint: "https://api.deepseek.com/chat/completions",
    modelsEndpoint: "https://api.deepseek.com/models",
    kind: "openai"
  },
  mistral: {
    name: "Mistral",
    key: key(process.env.MISTRAL_API_KEY),
    model: process.env.MISTRAL_MODEL || "mistral-small-latest",
    endpoint: "https://api.mistral.ai/v1/chat/completions",
    modelsEndpoint: "https://api.mistral.ai/v1/models",
    kind: "openai"
  }
};

const AUTO_ORDER = ["groq", "gemini", "openai", "anthropic", "openrouter", "deepseek", "mistral"];
const SYSTEM_PROMPT =
  "Sos GENESIS IA, un asistente personal. Respondé en español claro y natural. " +
  "Sé útil, preciso y honesto. No inventes datos, fuentes ni capacidades.";

async function fetchJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(TIMEOUT_MS)
  });
  const raw = await response.text();
  let data = {};
  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(`El proveedor devolvió una respuesta no válida (HTTP ${response.status}).`);
  }
  if (!response.ok) {
    const detail = data?.error?.message || data?.message ||
      (typeof data?.error === "string" ? data.error : "") ||
      `Error HTTP ${response.status}`;
    throw new Error(`${detail} [HTTP ${response.status}]`);
  }
  return data;
}

function messagesFrom(input) {
  if (!Array.isArray(input)) return [];
  return input
    .filter(item => item && ["user", "assistant"].includes(item.role))
    .slice(-24)
    .map(item => ({
      role: item.role,
      content: String(item.content ?? "").trim().slice(0, 10000)
    }))
    .filter(item => item.content.length > 0);
}

async function verifyProvider(id) {
  const p = PROVIDERS[id];
  if (!p.key) return { configured: false, connected: false, status: "not_configured" };

  // Anthropic no ofrece un endpoint de modelos adecuado para una comprobación
  // inocua de autenticación. La clave se marca como cargada y se valida al chatear.
  if (p.kind === "anthropic") {
    return { configured: true, connected: null, status: "key_loaded_not_tested" };
  }

  try {
    if (p.kind === "gemini") {
      await fetchJson(`${p.endpoint}/models?pageSize=1`, {
        headers: { "x-goog-api-key": p.key }
      });
    } else {
      await fetchJson(p.modelsEndpoint, {
        headers: { Authorization: `Bearer ${p.key}` }
      });
    }
    return { configured: true, connected: true, status: "connected" };
  } catch (error) {
    return {
      configured: true,
      connected: false,
      status: "connection_error",
      error: error.message
    };
  }
}

async function callOpenAICompatible(id, messages) {
  const p = PROVIDERS[id];
  const headers = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${p.key}`
  };
  if (id === "openrouter") {
    headers["HTTP-Referer"] = process.env.APP_URL || "https://chat-g-nesis-ia-5.onrender.com";
    headers["X-Title"] = "GENESIS IA";
  }
  const data = await fetchJson(p.endpoint, {
    method: "POST",
    headers,
    body: JSON.stringify({
      model: p.model,
      messages: [{ role: "system", content: SYSTEM_PROMPT }, ...messages],
      stream: false,
      max_tokens: 1400
    })
  });
  const content = data?.choices?.[0]?.message?.content;
  if (!content) throw new Error(`${p.name} no devolvió texto.`);
  return typeof content === "string"
    ? content
    : content.map(part => part.text || "").join("");
}

async function callGemini(messages) {
  const p = PROVIDERS.gemini;
  const contents = messages.map(message => ({
    role: message.role === "assistant" ? "model" : "user",
    parts: [{ text: message.content }]
  }));
  const data = await fetchJson(
    `${p.endpoint}/models/${encodeURIComponent(p.model)}:generateContent`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": p.key
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents,
        generationConfig: { maxOutputTokens: 1400 }
      })
    }
  );
  const text = data?.candidates?.[0]?.content?.parts
    ?.map(part => part.text || "").join("").trim();
  if (!text) throw new Error(data?.promptFeedback?.blockReason || "Gemini no devolvió texto.");
  return text;
}

async function callAnthropic(messages) {
  const p = PROVIDERS.anthropic;
  const data = await fetchJson(p.endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": p.key,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: p.model,
      max_tokens: 1400,
      system: SYSTEM_PROMPT,
      messages
    })
  });
  const text = (data.content || [])
    .filter(part => part.type === "text")
    .map(part => part.text)
    .join("\n").trim();
  if (!text) throw new Error("Claude no devolvió texto.");
  return text;
}

async function runProvider(id, messages) {
  const p = PROVIDERS[id];
  if (!p?.key) throw new Error(`${p?.name || id} no tiene una clave configurada en Render.`);
  if (p.kind === "gemini") return callGemini(messages);
  if (p.kind === "anthropic") return callAnthropic(messages);
  return callOpenAICompatible(id, messages);
}

app.get("/", (_req, res) => res.sendFile(path.join(__dirname, "index.html")));
app.get("/manifest.webmanifest", (_req, res) =>
  res.type("application/manifest+json").sendFile(path.join(__dirname, "manifest.webmanifest")));
app.get("/service-worker.js", (_req, res) =>
  res.set("Cache-Control", "no-cache").type("application/javascript")
    .sendFile(path.join(__dirname, "service-worker.js")));

app.get("/health", (_req, res) => {
  const configured = Object.keys(PROVIDERS).filter(id => Boolean(PROVIDERS[id].key));
  res.json({
    status: "ok",
    service: "GENESIS IA",
    version: VERSION,
    aiConfigured: configured.length > 0,
    providers: configured,
    primary: "groq",
    backup: "gemini"
  });
});

app.get("/api/providers", async (_req, res) => {
  const checks = await Promise.all(
    Object.keys(PROVIDERS).map(async id => [id, await verifyProvider(id)])
  );
  const states = Object.fromEntries(checks);
  const providers = [
    {
      id: "auto",
      name: "Automático (respaldo entre proveedores)",
      available: Object.values(PROVIDERS).some(p => Boolean(p.key)),
      configured: Object.values(PROVIDERS).some(p => Boolean(p.key))
    },
    ...Object.keys(PROVIDERS).map(id => ({
      id,
      name: PROVIDERS[id].name,
      model: PROVIDERS[id].model,
      ...states[id],
      available: states[id].configured
    }))
  ];
  const preferred = AUTO_ORDER.find(id => states[id].connected === true) ||
    AUTO_ORDER.find(id => states[id].configured) || "offline";
  res.json({ version: VERSION, default: preferred, providers });
});

app.get("/api/capabilities", (_req, res) => {
  res.json({
    version: VERSION,
    chat: "multi-provider",
    providers: Object.keys(PROVIDERS),
    offline: ["interfaz", "historial local"],
    notes: "Las respuestas de IA requieren Internet y al menos una clave API válida."
  });
});

app.post("/api/chat", async (req, res) => {
  const messages = messagesFrom(req.body?.messages);
  if (!messages.length) {
    return res.status(400).json({ error: "Escribí un mensaje para comenzar." });
  }

  const requested = String(req.body?.provider || "auto").toLowerCase();
  let order;

  if (requested === "auto") {
    order = AUTO_ORDER.filter(id => PROVIDERS[id].key);
  } else if (Object.hasOwn(PROVIDERS, requested)) {
    if (!PROVIDERS[requested].key) {
      return res.status(400).json({
        error: `${PROVIDERS[requested].name} no está configurado. Agregá su clave en Render.`
      });
    }
    // La selección manual respeta el proveedor elegido; no cambia silenciosamente.
    order = [requested];
  } else {
    return res.status(400).json({ error: "Proveedor desconocido." });
  }

  if (!order.length) {
    return res.status(503).json({
      error: "No hay proveedores configurados. Cargá al menos una clave API en Render."
    });
  }

  const errors = [];
  for (const id of order) {
    try {
      const reply = await runProvider(id, messages);
      return res.json({
        reply,
        provider: id,
        providerName: PROVIDERS[id].name,
        model: PROVIDERS[id].model,
        fallback: requested === "auto" && id !== order[0]
      });
    } catch (error) {
      console.error(`GENESIS IA ${id}: ${error.message}`);
      errors.push(`${PROVIDERS[id].name}: ${error.message}`);
      if (requested !== "auto") break;
    }
  }

  res.status(502).json({
    error: requested === "auto"
      ? "No se pudo obtener respuesta de ningún proveedor configurado."
      : `No se pudo obtener respuesta de ${PROVIDERS[requested].name}.`,
    details: errors
  });
});

app.use((error, _req, res, _next) => {
  console.error("GENESIS IA error:", error);
  res.status(500).json({ error: "Ocurrió un error interno en GENESIS IA." });
});

app.listen(PORT, "0.0.0.0", () => {
  const loaded = Object.keys(PROVIDERS).filter(id => PROVIDERS[id].key);
  console.log(`GENESIS IA ${VERSION} activa en puerto ${PORT}`);
  console.log("Claves cargadas:", loaded.join(", ") || "ninguna");
});
  
