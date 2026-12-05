import express from "express";
import { GoogleGenAI } from "@google/genai";
import path from "node:path";

const app = express();
const PORT = process.env.PORT || 10000;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

app.use(express.json({ limit: "2mb" }));
// ARCHIVOS PARA INSTALAR GENESIS IA Y USARLA SIN CONEXION
app.get("/manifest.webmanifest", (req, res) => {
  res.setHeader("Content-Type", "application/manifest+json");
  res.sendFile(path.join(process.cwd(), "manifest.webmanifest"));
});

app.get("/service-worker.js", (req, res) => {
  res.setHeader("Content-Type", "application/javascript");
  res.setHeader("Cache-Control", "no-cache");
  res.sendFile(path.join(process.cwd(), "service-worker.js"));
});

app.get("/", (req, res) => {
  res.sendFile(path.join(process.cwd(), "index.html"));
});

const ai = GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: GEMINI_API_KEY })
  : null;

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "GENESIS IA",
    version: "2.1.0-realtime",
    date: new Date().toISOString(),
    aiConfigured: Boolean(GEMINI_API_KEY)
  });
});

app.get("/api/capabilities", (req, res) => {
  res.json({
    chat: {
      status: GEMINI_API_KEY ? "configured_realtime_search" : "needs_api_key"
    },
    images: {
      status: GEMINI_API_KEY ? "provider_configured_check_model_access" : "needs_api_key"
    },
    stickers: {
      status: GEMINI_API_KEY ? "provider_configured_check_model_access" : "needs_api_key"
    },
    music: {
      status: GEMINI_API_KEY ? "provider_configured_check_model_access" : "needs_api_key"
    },
    video: { status: "integration_pending" },
    voice: { status: "integration_pending" },
    offline: { status: "local_chat_history_only" }
  });
});

app.get("/api/date", (req, res) => {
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
    }).format(now),
    year: new Intl.DateTimeFormat("es-AR", {
      timeZone: "America/Argentina/Cordoba",
      year: "numeric"
    }).format(now)
  });
});

function requireKey(res) {
  if (!GEMINI_API_KEY) {
    res.status(500).json({
      error: "Falta configurar GEMINI_API_KEY en Render."
    });
    return false;
  }
  return true;
}

function cleanPrompt(value, max = 1200) {
  return typeof value === "string"
    ? value.trim().slice(0, max)
    : "";
}

async function callInteractions(model, input, responseFormat, tools) {
  const body = { model, input };

  if (responseFormat) {
    body.response_format = responseFormat;
  }

  if (tools) {
    body.tools = tools;
  }

  const response = await fetch(
    "https://generativelanguage.googleapis.com/v1beta/interactions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": GEMINI_API_KEY
      },
      body: JSON.stringify(body)
    }
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      `Google API respondió HTTP ${response.status}.`
    );
  }

  return data;
}

function getGeneratedOutput(data, type) {
  const direct = type === "image"
    ? data.output_image
    : data.output_audio;

  if (direct?.data) return direct;

  for (const step of [...(data.steps || [])].reverse()) {
    if (step.type !== "model_output") continue;

    const content = step.content || [];

    const result = content.find(item =>
      item.type === type && item.data
    );

    if (result) return result;
  }

  return null;
}

// EXTRAER FUENTES DE INTERNET

function getSources(data) {
  const sources = [];

  for (const step of data.steps || []) {
    if (step.type !== "model_output") continue;

    for (const item of step.content || []) {
      for (const annotation of item.annotations || []) {
        if (
          annotation.type === "url_citation" &&
          annotation.url
        ) {
          sources.push({
            title: annotation.title || "Fuente consultada",
            url: annotation.url
          });
        }
      }
    }
  }

  return sources.filter((source, index, array) =>
    array.findIndex(item => item.url === source.url) === index
  );
}

// CHAT CON BÚSQUEDA EN INTERNET

app.post("/api/chat", async (req, res) => {
  try {
    if (!requireKey(res)) return;

    const messages = Array.isArray(req.body.messages)
      ? req.body.messages
      : [];

    const validMessages = messages
      .filter(m =>
        m && ["user", "assistant"].includes(m.role)
      )
      .slice(-20)
      .map(m => ({
        role: m.role === "assistant" ? "Génesis IA" : "Usuario",
        content: String(m.content || "").slice(0, 8000)
      }))
      .filter(m => m.content.trim());

    if (!validMessages.length) {
      return res.status(400).json({
        error: "No recibí ningún mensaje."
      });
    }

    const conversation = validMessages
      .map(m => `${m.role}: ${m.content}`)
      .join("\n\n");

    const prompt =
      "Sos GENESIS IA, un asistente inteligente que responde en español. " +
      "Ayudá al usuario con claridad y precisión. " +
      "Cuando la pregunta requiera información actual, noticias, precios, " +
      "clima, resultados o acontecimientos recientes, utilizá Google Search " +
      "para consultar información de Internet. No inventes resultados ni fuentes. " +
      "Si consultás Internet, explicá la información encontrada y utilizá " +
      "las fuentes disponibles. Si no podés verificar algo, decilo claramente.\n\n" +
      "Conversación:\n" + conversation;

    const data = await callInteractions(
      "gemini-3.8-flash",
      prompt,
      null,
      [{ type: "google_search" }]
    );

    const reply = data.output_text ||
      (data.steps || [])
        .filter(step => step.type === "model_output")
        .flatMap(step => step.content || [])
        .filter(item => item.type === "text")
        .map(item => item.text || "")
        .join("\n") ||
      "Gemini no devolvió texto.";

    return res.json({
      reply,
      sources: getSources(data),
      realtime: true,
      model: "gemini-3.8-flash"
    });

  } catch (error) {
    console.error("Error en chat de GENESIS IA:", error);

    return res.status(500).json({
      error: error.message || "Error al comunicarse con Gemini."
    });
  }
});

// GENERADOR DE IMÁGENES

app.post("/api/generate-image", async (req, res) => {
  try {
    if (!requireKey(res)) return;

    const prompt = cleanPrompt(req.body.prompt);

    if (!prompt) {
      return res.status(400).json({
        error: "Escribí una descripción para la imagen."
      });
    }

    const data = await callInteractions(
      "gemini-nano-banana-2.1",
      `Generá una imagen original de alta calidad basada en esta instrucción: ${prompt}`,
      {
        type: "image",
        mime_type: "image/jpeg",
        aspect_ratio: "1:1",
        image_size: "1K"
      }
    );

    const image = getGeneratedOutput(data, "image");

    if (!image?.data) {
      throw new Error(
        "El modelo no devolvió una imagen. Revisá el acceso al modelo y la cuota."
      );
    }

    return res.json({
      image: image.data,
      mimeType: image.mime_type || "image/jpeg",
      prompt
    });

  } catch (error) {
    console.error("Error al generar imagen:", error);

    return res.status(500).json({
      error: error.message || "No se pudo generar la imagen."
    });
  }
});

// GENERADOR DE STICKERS

app.post("/api/generate-sticker", async (req, res) => {
  try {
    if (!requireKey(res)) return;

    const prompt = cleanPrompt(req.body.prompt);

    if (!prompt) {
      return res.status(400).json({
        error: "Describí el sticker que querés crear."
      });
    }

    const stickerPrompt =
      "Diseñá un único sticker original, estilo ilustración limpia y expresiva, " +
      "sujeto centrado, contorno blanco grueso tipo pegatina, sin texto salvo que se solicite, " +
      "sin marcos ni elementos de interfaz. Fondo simple y uniforme. " +
      `Descripción: ${prompt}`;

    const data = await callInteractions(
      "gemini-nano-banana-2.1",
      stickerPrompt,
      {
        type: "image",
        mime_type: "image/jpeg",
        aspect_ratio: "1:1",
        image_size: "1K"
      }
    );

    const image = getGeneratedOutput(data, "image");

    if (!image?.data) {
      throw new Error(
        "El modelo no devolvió el sticker. Probá otra descripción."
      );
    }

    return res.json({
      image: image.data,
      mimeType: image.mime_type || "image/jpeg",
      prompt
    });

  } catch (error) {
    console.error("Error al generar sticker:", error);

    return res.status(500).json({
      error: error.message || "No se pudo generar el sticker."
    });
  }
});

// GENERADOR DE MÚSICA

app.post("/api/generate-music", async (req, res) => {
  try {
    if (!requireKey(res)) return;

    const prompt = cleanPrompt(req.body.prompt, 1800);
    const style = cleanPrompt(req.body.style, 100);

    const mode = req.body.mode === "instrumental"
      ? "instrumental"
      : "song";

    if (!prompt) {
      return res.status(400).json({
        error: "Describí la música que querés crear."
      });
    }

    const direction = mode === "instrumental"
      ? "Crear una pieza completamente instrumental, sin voz ni letra cantada."
      : "Crear una canción completa con voz cantada y letra original en español.";

    const musicPrompt =
      `${direction} ` +
      `Estilo musical: ${style || "a elección según la descripción"}. ` +
      `Idea y detalles: ${prompt}. ` +
      "No imitar la voz de artistas reales ni copiar canciones existentes.";

    const data = await callInteractions(
      "lyria-3.5",
      musicPrompt,
      {
        type: "audio"
      }
    );

    const audio = getGeneratedOutput(data, "audio");

    if (!audio?.data) {
      throw new Error(
        "El modelo no devolvió audio. Revisá el acceso al modelo y la cuota."
      );
    }

    return res.json({
      audio: audio.data,
      mimeType: audio.mime_type || "audio/mpeg",
      lyrics: data.output_text || "",
      mode
    });

  } catch (error) {
    console.error("Error al generar música:", error);

    return res.status(500).json({
      error: error.message || "No se pudo generar la música."
    });
  }
});

// INICIAR SERVIDOR

app.listen(PORT, "0.0.0.0", () => {
  console.log(`GENESIS IA funcionando en puerto ${PORT}`);
});
    

      
  
    


 
