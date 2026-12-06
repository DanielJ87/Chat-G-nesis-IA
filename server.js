import express from "express";
import path from "node:path";

const app = express();
const PORT = process.env.PORT || 10000;
const VERSION = "3.2.0";
const REQUEST_TIMEOUT_MS = 20000;

const KEYS = {
  groq: process.env.GROQ_API_KEY?.trim(),
  gemini: process.env.GEMINI_API_KEY?.trim(),
  openrouter: process.env.OPENROUTER_API_KEY?.trim(),
  openai: process.env.OPENAI_API_KEY?.trim(),
  anthropic: process.env.ANTHROPIC_API_KEY?.trim(),
  deepseek: process.env.DEEPSEEK_API_KEY?.trim(),
  mistral: process.env.MISTRAL_API_KEY?.trim()
};

const MODELS = {
  groq: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
  gemini: process.env.GEMINI_MODEL || "gemini-2.5-flash",
  openrouter: process.env.OPENROUTER_MODEL || "openrouter/free",
  openai: process.env.OPENAI_MODEL || "gpt-4.1-mini",
  anthropic: process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest",
  deepseek: process.env.DEEPSEEK_MODEL || "deepseek-chat",
  mistral: process.env.MISTRAL_MODEL || "mistral-small-latest"
};

const LABELS = {
  groq: "Groq", gemini: "Gemini", openrouter: "OpenRouter",
  openai: "OpenAI", anthropic: "Claude", deepseek: "DeepSeek",
  mistral: "Mistral"
};

const ENDPOINTS = {
  groq: "https://api.groq.com/openai/v1/chat/completions",
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
  openai: "https://api.openai.com/v1/chat/completions",
  deepseek: "https://api.deepseek.com/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions"
};

app.use(express.json({ limit: "2mb" }));
app.use(express.static(process.cwd(), { index: false }));

app.get("/", (_req, res) => res.sendFile(path.join(process.cwd(), "index.html")));
app.get("/manifest.webmanifest", (_req, res) =>
  res.type("application/manifest+json").sendFile(path.join(process.cwd(), "manifest.webmanifest")));
app.get("/service-worker.js", (_req, res) =>
  res.type("application/javascript").set("Cache-Control", "no-cache")
    .sendFile(path.join(process.cwd(), "service-worker.js")));

function configuredProviders() {
  return Object.keys(KEYS).filter(name => Boolean(KEYS[name]));
}

function systemPrompt() {
  return "Sos GENESIS IA, un asistente personal inteligente. Respondé en español claro y natural. Sé útil, honesto y preciso. Si no sabés algo, decilo; no inventes datos, fuentes ni capacidades.";
}

function cleanMessages(input) {
  if (!Array.isArray(input)) return [];
  return input.filter(m => m && ["user", "assistant"].includes(m.role))
    .slice(-20)
    .map(m => ({ role: m.role, content: String(m.content || "").slice(0, 8000) }))
    .filter(m => m.content.trim());
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
  });
  const raw = await response.text();
  let data;
  try { data = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error(`Respuesta no válida del proveedor (HTTP ${response.status}).`); }

  if (!response.ok) {
    const detail = data?.error?.message ||
      (typeof data?.error === "string" ? data.error : null) ||
      data?.message || `Error HTTP ${response.status}`;
    throw new Error(detail);
  }
  return data;
}

// Comprueba autenticación consultando la lista de modelos: no genera texto ni consume tokens.
async function checkProvider(name) {
  if (!KEYS[name]) return { configured: false, connected: false, status: "not_configured" };
  try {
    if (name === "groq") {
      await request("https://api.groq.com/openai/v1/models", {
        headers: { Authorization: `Bearer ${KEYS.groq}` }
      });
      return { configured: true, connected: true, status: "connected" };
    }
    if (name === "gemini") {
      await request("https://generativelanguage.googleapis.com/v1beta/models", {
        headers: { "x-goog-api-key": KEYS.gemini }
      });
      return { configured: true, connected: true, status: "connected" };
    }
    return { configured: true, connected: null, status: "key_present_not_tested" };
  } catch (error) {
    const message = error.name === "TimeoutError" || error.name === "AbortError"
      ? "Tiempo de espera agotado al verificar el proveedor."
      : error.message;
    console.error(`GENESIS IA diagnóstico ${name}: ${message}`);
    return { configured: true, connected: false, status: "connection_error", error: message };
  }
}

async function callGroq(messages) {
  const data = await request(ENDPOINTS.groq, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${KEYS.groq}`
    },
    body: JSON.stringify({
      model: MODELS.groq,
      messages: [{ role: "system", content: systemPrompt() }, ...messages],
      stream: false,
      max_tokens: 1200
    })
  });
  const reply = data.choices?.[0]?.message?.content;
  if (!reply) throw new Error("Groq no devolvió una respuesta de texto.");
  return typeof reply === "string" ? reply : JSON.stringify(reply);
}

async function callGemini(messages) {
  const contents = messages.map(m => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }]
  }));
  const data = await request(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(MODELS.gemini)}:generateContent`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": KEYS.gemini },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: systemPrompt() }] },
        contents,
        generationConfig: { maxOutputTokens: 1200 }
      })
    }
  );
  const reply = data.candidates?.[0]?.content?.parts?.map(p => p.text || "").join("").trim();
  if (!reply) throw new Error(data.promptFeedback?.blockReason || "Gemini no devolvió texto.");
  return reply;
}

async function callOpenAICompatible(name, messages) {
  const data = await request(ENDPOINTS[name], {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${KEYS[name]}`,
      ...(name === "openrouter" ? {
        "HTTP-Referer": process.env.APP_URL || "https://chat-g-nesis-ia-5.onrender.com",
        "X-Title": "GENESIS IA"
      } : {})
    },
    body: JSON.stringify({
      model: MODELS[name],
      messages: [{ role: "system", content: systemPrompt() }, ...messages],
      stream: false,
      max_tokens: 1200
    })
  });
  const reply = data.choices?.[0]?.message?.content;
  if (!reply) throw new Error(`${LABELS[name]} no devolvió texto.`);
  return typeof reply === "string" ? reply : JSON.stringify(reply);
}

async function callClaude(messages) {
  const data = await request("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": KEYS.anthropic,
      "anthropic-version": "2023-06-01"
    },
    body: JSON.stringify({
      model: MODELS.anthropic, max_tokens: 1200,
      system: systemPrompt(), messages
    })
  });
  const reply = (data.content || []).filter(x => x.type === "text").map(x => x.text).join("\n");
  if (!reply) throw new Error("Claude no devolvió texto.");
  return reply;
}

async function runProvider(name, messages) {
  if (!KEYS[name]) throw new Error(`${LABELS[name]} no está configurado en Render.`);
  if (name === "groq") return callGroq(messages);
  if (name === "gemini") return callGemini(messages);
  if (name === "anthropic") return callClaude(messages);
  return callOpenAICompatible(name, messages);
}

app.get("/health", (_req, res) => {
  const configured = configuredProviders();
  res.json({
    status: "ok", service: "GENESIS IA", version: VERSION,
    primary: "groq", backup: "gemini",
    aiConfigured: configured.length > 0, providers: configured
  });
});

app.get("/api/providers", async (_req, res) => {
  const checks = await Promise.all(["groq", "gemini"].map(async id =>
    [id, await checkProvider(id)]));
  const states = Object.fromEntries(checks);
  const otherProviders = Object.keys(KEYS).filter(id => !["groq", "gemini"].includes(id));
  const providers = [
    { id: "auto", name: "Automático (Groq + Gemini)", available:
      states.groq.connected === true || states.gemini.connected === true },
    ...["groq", "gemini"].map(id => ({
      id, name: LABELS[id], available: states[id].connected === true,
      configured: states[id].configured, status: states[id].status,
      ...(states[id].error ? { error: states[id].error } : {})
    })),
    ...otherProviders.map(id => ({
      id, name: LABELS[id], available: Boolean(KEYS[id]),
      configured: Boolean(KEYS[id]), status: KEYS[id] ? "key_present_not_tested" : "not_configured"
    }))
  ];
  const defaultProvider = states.groq.connected ? "groq" :
    states.gemini.connected ? "gemini" :
    otherProviders.find(id => KEYS[id]) || "offline";
  res.json({ version: VERSION, default: defaultProvider, providers, diagnostics: states });
});

app.get("/api/date", (_req, res) => {
  const now = new Date();
  res.json({
    iso: now.toISOString(),
    date: new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Cordoba", dateStyle: "full"
    }).format(now),
    time: new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Cordoba", timeStyle: "medium"
    }).format(now)
  });
});

app.get("/api/capabilities", (_req, res) => {
  const configured = configuredProviders();
  res.json({
    chat: { status: configured.length ? "configured" : "needs_api_key" },
    primary: "groq", backup: "gemini", providers: configured,
    offline: { status: "local_history_and_basic_interface" },
    images: { status: "not_enabled_in_multi_ai_chat_build" },
    voice: { status: "browser_speech_supported_when_available" }
  });
});

app.post("/api/chat", async (req, res) => {
  const messages = cleanMessages(req.body?.messages);
  if (!messages.length) return res.status(400).json({ error: "No recibí ningún mensaje válido." });

  const requested = String(req.body?.provider || "auto").toLowerCase();
  const configured = configuredProviders();
  if (!configured.length) {
    return res.status(503).json({ error: "No hay proveedores configurados. Revisá las claves API en Render." });
  }

  let order;
  if (requested === "auto" || requested === "groq") {
    order = ["groq", "gemini", "openrouter", "openai", "anthropic", "deepseek", "mistral"]
      .filter(id => configured.includes(id));
  } else if (Object.prototype.hasOwnProperty.call(KEYS, requested)) {
    if (!KEYS[requested]) return res.status(400).json({ error: `${LABELS[requested]} no está configurado en Render.` });
    order = [requested];
  } else {
    return res.status(400).json({ error: "Proveedor de inteligencia artificial desconocido." });
  }

  const preferred = order[0];
  const errors = [];
  for (const provider of order) {
    try {
      console.log(`GENESIS IA: intentando ${LABELS[provider]}`);
      const reply = await runProvider(provider, messages);
      console.log(`GENESIS IA: respondió ${LABELS[provider]}`);
      return res.json({
        reply, provider, providerName: LABELS[provider],
        model: MODELS[provider], fallback: provider !== preferred
      });
    } catch (error) {
      console.error(`GENESIS IA ${provider}: ${error.message}`);
      errors.push(`${LABELS[provider]}: ${error.message}`);
    }
  }
  return res.status(502).json({
    error: "No se pudo obtener respuesta de las inteligencias configuradas.",
    details: errors
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log(`GENESIS IA ${VERSION} FUNCIONANDO`);
  console.log(`Puerto: ${PORT}`);
  console.log("Motor principal: Groq");
  console.log("Respaldo automático: Gemini");
  console.log("Claves presentes:", configuredProviders().join(", ") || "ninguna");
  console.log("--------------------------------");
});
  
