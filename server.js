
import express from "express";
import path from "node:path";

const app = express();
const PORT = process.env.PORT || 10000;

const KEYS = {
  groq: process.env.GROQ_API_KEY,
  gemini: process.env.GEMINI_API_KEY,
  openrouter: process.env.OPENROUTER_API_KEY,
  openai: process.env.OPENAI_API_KEY,
  anthropic: process.env.ANTHROPIC_API_KEY,
  deepseek: process.env.DEEPSEEK_API_KEY,
  mistral: process.env.MISTRAL_API_KEY
};

const MODELS = {
  groq: process.env.GROQ_MODEL || "openai/gpt-oss-120b",
  gemini: process.env.GEMINI_MODEL || "gemini-4-hydrogen",
  openrouter: process.env.OPENROUTER_MODEL || "openrouter/free",
  openai: process.env.OPENAI_MODEL || "gpt-4.1-mini",
  anthropic: process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest",
  deepseek: process.env.DEEPSEEK_MODEL || "deepseek-chat",
  mistral: process.env.MISTRAL_MODEL || "mistral-small-latest"
};

app.use(express.json({ limit: "2mb" }));
app.use(express.static(process.cwd(), { index: false }));

app.get("/", (_req, res) =>
  res.sendFile(path.join(process.cwd(), "index.html"))
);

app.get("/manifest.webmanifest", (_req, res) => {
  res.type("application/manifest+json")
    .sendFile(path.join(process.cwd(), "manifest.webmanifest"));
});

app.get("/service-worker.js", (_req, res) => {
  res.type("application/javascript")
    .set("Cache-Control", "no-cache")
    .sendFile(path.join(process.cwd(), "service-worker.js"));
});

function configuredProviders() {
  return Object.keys(KEYS).filter(name => Boolean(KEYS[name]));
}

function providerLabel(name) {
  return {
    groq: "Groq",
    gemini: "Gemini",
    openrouter: "OpenRouter",
    openai: "OpenAI",
    anthropic: "Claude",
    deepseek: "DeepSeek",
    mistral: "Mistral"
  }[name] || name;
}

function cleanMessages(input) {
  if (!Array.isArray(input)) return [];

  return input
    .filter(m => m && ["user", "assistant"].includes(m.role))
    .slice(-20)
    .map(m => ({
      role: m.role,
      content: String(m.content || "").slice(0, 8000)
    }))
    .filter(m => m.content.trim());
}

function systemPrompt() {
  return "Sos GENESIS IA, un asistente personal inteligente. " +
    "Respondé siempre en español claro y natural. " +
    "Sé útil, honesto y preciso. " +
    "Si no sabés algo, decilo. No inventes datos ni fuentes.";
}

async function readJson(response) {
  const raw = await response.text();
  let data;

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(
      `Respuesta no válida del proveedor (HTTP ${response.status}).`
    );
  }

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      data?.error ||
      `Error HTTP ${response.status}`
    );
  }

  return data;
}

// GROQ: INTELIGENCIA PRINCIPAL

async function callGroq(messages) {
  const response = await fetch(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${KEYS.groq}`
      },
      body: JSON.stringify({
        model: MODELS.groq,
        messages: [
          { role: "system", content: systemPrompt() },
          ...messages
        ],
        temperature: 0.7,
        max_completion_tokens: 2048,
        stream: false
      }),
      signal: AbortSignal.timeout(45000)
    }
  );

  const data = await readJson(response);
  const reply = data.choices?.[0]?.message?.content;

  if (!reply) throw new Error("Groq no devolvió texto.");

  return typeof reply === "string"
    ? reply
    : JSON.stringify(reply);
}

// GEMINI: RESPALDO AUTOMÁTICO

async function callGemini(messages) {
  const conversation = messages.map(m =>
    `${m.role === "assistant" ? "GENESIS IA" : "Usuario"}: ${m.content}`
  ).join("\n\n");

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": KEYS.gemini
      },
      body: JSON.stringify({
        model: MODELS.gemini,
        input: `${systemPrompt()}\n\nConversación:\n${conversation}`
      }),
      signal: AbortSignal.timeout(45000)
    }
  );

  const data = await readJson(response);

  const reply = data.output_text ||
    (data.steps || [])
      .filter(s => s.type === "model_output")
      .flatMap(s => s.content || [])
      .filter(c => c.type === "text")
      .map(c => c.text || "")
      .join("\n");

  if (!reply) throw new Error("Gemini no devolvió texto.");

  return reply;
}

// OTROS PROVEEDORES COMPATIBLES

async function callOpenAICompatible(name, messages) {
  const endpoints = {
    openrouter: "https://openrouter.ai/api/v1/chat/completions",
    openai: "https://api.openai.com/v1/chat/completions",
    deepseek: "https://api.deepseek.com/chat/completions",
    mistral: "https://api.mistral.ai/v1/chat/completions"
  };

  const response = await fetch(endpoints[name], {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${KEYS[name]}`,
      ...(name === "openrouter" ? {
        "HTTP-Referer": process.env.APP_URL ||
          "https://chat-g-nesis-ia-5.onrender.com",
        "X-Title": "GENESIS IA"
      } : {})
    },
    body: JSON.stringify({
      model: MODELS[name],
      messages: [
        { role: "system", content: systemPrompt() },
        ...messages
      ],
      stream: false
    }),
    signal: AbortSignal.timeout(45000)
  });

  const data = await readJson(response);
  const reply = data.choices?.[0]?.message?.content;

  if (!reply) throw new Error(`${providerLabel(name)} no devolvió texto.`);

  return typeof reply === "string"
    ? reply
    : JSON.stringify(reply);
}

async function callClaude(messages) {
  const response = await fetch(
    "https://api.anthropic.com/v1/messages",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-api-key": KEYS.anthropic,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: MODELS.anthropic,
        max_tokens: 1200,
        system: systemPrompt(),
        messages
      }),
      signal: AbortSignal.timeout(45000)
    }
  );

  const data = await readJson(response);

  const reply = (data.content || [])
    .filter(x => x.type === "text")
    .map(x => x.text)
    .join("\n");

  if (!reply) throw new Error("Claude no devolvió texto.");

  return reply;
}

async function runProvider(name, messages) {
  if (!KEYS[name]) {
    throw new Error(`${providerLabel(name)} no está configurado.`);
  }

  if (name === "groq") return callGroq(messages);
  if (name === "gemini") return callGemini(messages);
  if (name === "anthropic") return callClaude(messages);

  return callOpenAICompatible(name, messages);
}

// ESTADO DEL SERVIDOR

app.get("/health", (_req, res) => {
  const providers = configuredProviders();

  res.json({
    status: "ok",
    service: "GENESIS IA",
    version: "3.1.0-groq-primary",
    aiConfigured: providers.length > 0,
    primary: providers.includes("groq") ? "groq" : providers[0] || "offline",
    fallback: providers.includes("gemini"),
    providers,
    date: new Date().toISOString()
  });
});

// PROVEEDORES DISPONIBLES

app.get("/api/providers", (_req, res) => {
  const configured = configuredProviders();

  const defaultProvider =
    configured.includes("groq") ? "groq" :
    configured.includes("gemini") ? "gemini" :
    configured[0] || "offline";

  res.json({
    default: defaultProvider,
    providers: [
      {
        id: "auto",
        name: "Automático (Groq + Gemini)",
        available: configured.length > 0
      },
      ...Object.keys(KEYS).map(id => ({
        id,
        name: providerLabel(id),
        available: configured.includes(id)
      }))
    ]
  });
});

// FECHA Y HORA

app.get("/api/date", (_req, res) => {
  const now = new Date();

  res.json({
    iso: now.toISOString(),
    date: new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Cordoba",
      dateStyle: "full"
    }).format(now),
    time: new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Cordoba",
      timeStyle: "medium"
    }).format(now)
  });
});

// CAPACIDADES

app.get("/api/capabilities", (_req, res) => {
  res.json({
    chat: {
      status: configuredProviders().length ? "configured" : "needs_api_key"
    },
    providers: configuredProviders(),
    primary: "groq",
    fallback: "gemini",
    offline: {
      status: "local_history_and_basic_interface"
    },
    images: {
      status: "not_enabled_in_multi_ai_chat_build"
    },
    voice: {
      status: "browser_speech_supported_when_available"
    }
  });
});

// CHAT PRINCIPAL

app.post("/api/chat", async (req, res) => {
  const messages = cleanMessages(req.body?.messages);

  if (!messages.length) {
    return res.status(400).json({
      error: "No recibí ningún mensaje válido."
    });
  }

  const requested = String(
    req.body?.provider || "auto"
  ).toLowerCase();

  const configured = configuredProviders();

  if (!configured.length) {
    return res.status(503).json({
      error: "Configurá GROQ_API_KEY o GEMINI_API_KEY en Render."
    });
  }

  let order;

  if (requested === "auto") {
    order = ["groq", "gemini"].filter(
      p => configured.includes(p)
    );

    if (!order.length) {
      order = configured.slice(0, 1);
    }
  } else {
    if (!configured.includes(requested)) {
      return res.status(400).json({
        error: `${providerLabel(requested)} no está configurado.`
      });
    }

    order = [requested];
  }

  const errors = [];

  for (const provider of order) {
    try {
      console.log(`GENESIS IA: intentando ${providerLabel(provider)}`);

      const reply = await runProvider(provider, messages);

      console.log(`GENESIS IA: respuesta recibida de ${providerLabel(provider)}`);

      return res.json({
        reply,
        provider,
        providerName: providerLabel(provider),
        model: MODELS[provider],
        fallback: provider !== order[0]
      });

    } catch (error) {
      console.error(
        `GENESIS IA ${provider}:`,
        error.message
      );

      errors.push(
        `${providerLabel(provider)}: ${error.message}`
      );
    }
  }

  return res.status(502).json({
    error: "No se pudo obtener respuesta de las inteligencias configuradas.",
    details: errors
  });
});

// INICIAR SERVIDOR

app.listen(PORT, "0.0.0.0", () => {
  console.log(`GENESIS IA 3.1 funcionando en puerto ${PORT}`);
  console.log("Motor principal: Groq");
  console.log("Respaldo automático: Gemini");
});
      
