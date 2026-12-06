
import express from "express";
import path from "node:path";

const app = express();
const PORT = process.env.PORT || 10000;

// ==========================================
// GENESIS IA 3.1.1 - CONFIGURACION
// ==========================================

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
  gemini: process.env.GEMINI_MODEL || "gemini-4-hydrogen",
  openrouter: process.env.OPENROUTER_MODEL || "openrouter/free",
  openai: process.env.OPENAI_MODEL || "gpt-4.1-mini",
  anthropic: process.env.ANTHROPIC_MODEL || "claude-3-5-haiku-latest",
  deepseek: process.env.DEEPSEEK_MODEL || "deepseek-chat",
  mistral: process.env.MISTRAL_MODEL || "mistral-small-latest"
};

const LABELS = {
  groq: "Groq",
  gemini: "Gemini",
  openrouter: "OpenRouter",
  openai: "OpenAI",
  anthropic: "Claude",
  deepseek: "DeepSeek",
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

app.get("/", (_req, res) => {
  res.sendFile(path.join(process.cwd(), "index.html"));
});

app.get("/manifest.webmanifest", (_req, res) => {
  res.type("application/manifest+json")
    .sendFile(path.join(process.cwd(), "manifest.webmanifest"));
});

app.get("/service-worker.js", (_req, res) => {
  res.type("application/javascript")
    .set("Cache-Control", "no-cache")
    .sendFile(path.join(process.cwd(), "service-worker.js"));
});

// ==========================================
// DETECCION DE PROVEEDORES
// ==========================================

function configuredProviders() {
  return Object.keys(KEYS).filter(name => Boolean(KEYS[name]));
}

function systemPrompt() {
  return "Sos GENESIS IA, un asistente personal inteligente. Respondé en español claro y natural. Sé útil, honesto y preciso. Si no sabés algo, decilo; no inventes datos, fuentes ni capacidades.";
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

// ==========================================
// RESPUESTAS HTTP
// ==========================================

async function readJson(response) {
  const raw = await response.text();
  let data;

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    throw new Error(
      `Respuesta no válida del proveedor. HTTP ${response.status}`
    );
  }

  if (!response.ok) {
    const detail = data?.error?.message ||
      (typeof data?.error === "string" ? data.error : null) ||
      `Error HTTP ${response.status}`;

    throw new Error(detail);
  }

  return data;
}

// ==========================================
// MOTOR GROQ
// ==========================================

async function callGroq(messages) {
  const response = await fetch(ENDPOINTS.groq, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${KEYS.groq}`
    },
    body: JSON.stringify({
      model: MODELS.groq,
      messages: [
        { role: "system", content: systemPrompt() },
        ...messages
      ],
      stream: false
    })
  });

  const data = await readJson(response);
  const reply = data.choices?.[0]?.message?.content;

  if (!reply) {
    throw new Error("Groq no devolvió una respuesta.");
  }

  return typeof reply === "string" ? reply : JSON.stringify(reply);
}

// ==========================================
// MOTOR GEMINI
// ==========================================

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
      })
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

  if (!reply) {
    throw new Error("Gemini no devolvió texto.");
  }

  return reply;
}

// ==========================================
// OTROS PROVEEDORES COMPATIBLES
// ==========================================

async function callOpenAICompatible(name, messages) {
  const response = await fetch(ENDPOINTS[name], {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${KEYS[name]}`,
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
    })
  });

  const data = await readJson(response);
  const reply = data.choices?.[0]?.message?.content;

  if (!reply) {
    throw new Error(`${LABELS[name]} no devolvió texto.`);
  }

  return typeof reply === "string" ? reply : JSON.stringify(reply);
}

// ==========================================
// CLAUDE
// ==========================================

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
      })
    }
  );

  const data = await readJson(response);

  const reply = (data.content || [])
    .filter(x => x.type === "text")
    .map(x => x.text)
    .join("\n");

  if (!reply) {
    throw new Error("Claude no devolvió texto.");
  }

  return reply;
}

// ==========================================
// EJECUTAR PROVEEDOR
// ==========================================

async function runProvider(name, messages) {
  if (!KEYS[name]) {
    throw new Error(`${LABELS[name]} no está configurado.`);
  }

  if (name === "groq") return callGroq(messages);
  if (name === "gemini") return callGemini(messages);
  if (name === "anthropic") return callClaude(messages);

  return callOpenAICompatible(name, messages);
}

// ==========================================
// ESTADO DEL SERVIDOR
// ==========================================

app.get("/health", (_req, res) => {
  const configured = configuredProviders();

  res.json({
    status: "ok",
    service: "GENESIS IA",
    version: "3.1.1",
    primary: "groq",
    backup: "gemini",
    aiConfigured: configured.length > 0,
    providers: configured
  });
});

// ==========================================
// ESTADO DE LAS INTELIGENCIAS
// ==========================================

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
        name: "Automático (Groq + respaldo)",
        available: configured.length > 0
      },
      ...Object.keys(KEYS).map(id => ({
        id,
        name: LABELS[id],
        available: configured.includes(id)
      }))
    ]
  });
});

// ==========================================
// FECHA Y HORA
// ==========================================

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

// ==========================================
// CAPACIDADES
// ==========================================

app.get("/api/capabilities", (_req, res) => {
  const configured = configuredProviders();

  res.json({
    chat: {
      status: configured.length ? "configured" : "needs_api_key"
    },
    primary: "groq",
    backup: "gemini",
    providers: configured,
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

// ==========================================
// CHAT INTELIGENTE
// ==========================================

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
      error: "No hay proveedores configurados. Revisá las claves API en Render."
    });
  }

  let order = [];

  if (requested === "auto") {
    order = [
      "groq",
      "gemini",
      "openrouter",
      "openai",
      "anthropic",
      "deepseek",
      "mistral"
    ].filter(p => configured.includes(p));

  } else if (requested === "groq") {
    // Groq principal; si falla, Gemini toma el relevo.
    order = ["groq", "gemini"].filter(
      p => configured.includes(p)
    );

  } else if (KEYS.hasOwnProperty(requested)) {
    if (!configured.includes(requested)) {
      return res.status(400).json({
        error: `${LABELS[requested]} no está configurado en Render.`
      });
    }

    order = [requested];

  } else {
    return res.status(400).json({
      error: "Proveedor de inteligencia artificial desconocido."
    });
  }

  const preferred = order[0];
  const errors = [];

  for (const provider of order) {
    try {
      console.log(`GENESIS IA: intentando ${LABELS[provider]}`);

      const reply = await runProvider(provider, messages);

      console.log(`GENESIS IA: respondió ${LABELS[provider]}`);

      return res.json({
        reply,
        provider,
        providerName: LABELS[provider],
        model: MODELS[provider],
        fallback: provider !== preferred
      });

    } catch (error) {
      console.error(
        `GENESIS IA ${provider}:`,
        error.message
      );

      errors.push(
        `${LABELS[provider]}: ${error.message}`
      );
    }
  }

  return res.status(502).json({
    error: "No se pudo obtener respuesta de las inteligencias configuradas.",
    details: errors
  });
});

// ==========================================
// INICIO DEL SERVIDOR
// ==========================================

app.listen(PORT, "0.0.0.0", () => {
  console.log("--------------------------------");
  console.log("GENESIS IA 3.1.1 FUNCIONANDO");
  console.log(`Puerto: ${PORT}`);
  console.log("Motor principal: Groq");
  console.log("Respaldo automático: Gemini");
  console.log("Proveedores configurados:", configuredProviders());
  console.log("--------------------------------");
});
    
