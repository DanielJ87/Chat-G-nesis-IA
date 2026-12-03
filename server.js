dede
import express from "express";
import { GoogleGenAI } from "@google/genai";
import path from "node:path";
import { timingSafeEqual } from "node:crypto";

const app = express();
const PORT = process.env.PORT || 10000;

const GEMINI_API_KEY = process.env.GEMINI_API_KEY;
const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
const GENESIS_ACCESS_PASSWORD = process.env.GENESIS_ACCESS_PASSWORD;

const CHAT_MODEL = process.env.GEMINI_CHAT_MODEL || "gemini-3.5-flash-lite";
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || "gemini-3.1-flash-image";
const MUSIC_MODEL = process.env.GEMINI_MUSIC_MODEL || "lyria-3-clip-preview";

const ai = GEMINI_API_KEY
  ? new GoogleGenAI({ apiKey: GEMINI_API_KEY })
  : null;

app.disable("x-powered-by");
app.set("trust proxy", 1);

app.use(express.json({ limit: "2mb" }));

// Límite sencillo para evitar solicitudes excesivas.
const requestCounts = new Map();

app.use("/api", (req, res, next) => {
  const now = Date.now();
  const ip = req.ip || req.socket.remoteAddress || "unknown";
  const windowMs = 60 * 1000;
  const maxRequests = 40;

  let entry = requestCounts.get(ip);

  if (!entry || now - entry.start > windowMs) {
    entry = { start: now, count: 0 };
  }

  entry.count++;
  requestCounts.set(ip, entry);

  if (requestCounts.size > 2000) {
    for (const [key, value] of requestCounts) {
      if (now - value.start > windowMs) requestCounts.delete(key);
    }
  }

  if (entry.count > maxRequests) {
    return res.status(429).json({
      error: "Demasiadas solicitudes. Esperá un minuto e intentá nuevamente."
    });
  }

  next();
});

// Página principal.
app.get("/", (req, res) => {
  res.sendFile(path.join(process.cwd(), "index.html"));
});

// Estado del servidor.
app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "GENESIS IA",
    aiConfigured: Boolean(GEMINI_API_KEY),
    memoryConfigured: Boolean(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY),
    date: new Date().toISOString()
  });
});

// Fecha y hora de Argentina.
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

function requireAI(res) {
  if (!ai) {
    res.status(500).json({
      error: "Falta configurar GEMINI_API_KEY en las variables de entorno de Render."
    });
    return false;
  }
  return true;
}

function cleanText(value, maxLength = 8000) {
  if (typeof value !== "string") return "";
  return value.trim().slice(0, maxLength);
}

function getErrorMessage(error) {
  const message = error?.message || "Error interno del servidor.";
  return String(message).slice(0, 700);
}

// Lee las salidas de texto, imagen o audio de Interactions API.
function getOutput(interaction, type) {
  const shortcut = {
    text: interaction?.output_text,
    image: interaction?.output_image,
    audio: interaction?.output_audio
  }[type];

  if (shortcut) return shortcut;

  for (const step of interaction?.steps || []) {
    if (step.type !== "model_output") continue;

    for (const item of step.content || []) {
      if (item.type === type) return item;
    }
  }

  return null;
}

// Comprueba la contraseña de acceso a la memoria.
function requireGenesisPassword(req, res) {
  if (!GENESIS_ACCESS_PASSWORD) {
    res.status(500).json({
      error: "Falta configurar GENESIS_ACCESS_PASSWORD en Render."
    });
    return false;
  }

  const received = req.get("x-genesis-password") || "";
  const expectedBuffer = Buffer.from(GENESIS_ACCESS_PASSWORD);
  const receivedBuffer = Buffer.from(received);

  const valid =
    expectedBuffer.length === receivedBuffer.length &&
    timingSafeEqual(expectedBuffer, receivedBuffer);

  if (!valid) {
    res.status(401).json({
      error: "Contraseña de acceso incorrecta."
    });
    return false;
  }

  return true;
}

// Comunicación con Supabase.
async function supabaseRequest(endpoint, options = {}) {
  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    throw new Error(
      "Falta configurar SUPABASE_URL y SUPABASE_SERVICE_ROLE_KEY en Render."
    );
  }

  const baseUrl = SUPABASE_URL.replace(/\/+$/, "");
  const response = await fetch(`${baseUrl}/rest/v1/${endpoint}`, {
    ...options,
    headers: {
      apikey: SUPABASE_SERVICE_ROLE_KEY,
      Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
      "Content-Type": "application/json",
      ...(options.headers || {})
    }
  });

  const body = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      body?.message ||
      body?.error ||
      `Error de Supabase: HTTP ${response.status}`
    );
  }

  return body;
}

// CHAT PRINCIPAL.
app.post("/api/chat", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const incoming = Array.isArray(req.body?.messages)
      ? req.body.messages
      : [];

    const messages = incoming
      .filter(message =>
        message &&
        ["user", "assistant"].includes(message.role)
      )
      .slice(-20)
      .map(message => ({
        role: message.role,
        content: cleanText(message.content, 8000)
      }))
      .filter(message => message.content);

    if (!messages.length) {
      return res.status(400).json({
        error: "No recibí ningún mensaje para responder."
      });
    }

    const conversation = messages.map(message => {
      const speaker = message.role === "user" ? "USUARIO" : "GENESIS IA";
      return `${speaker}:\n${message.content}`;
    }).join("\n\n");

    const prompt = `
Sos GENESIS IA, un asistente personal inteligente.
Respondé siempre en español, salvo que el usuario solicite otro idioma.
Sé claro, útil, respetuoso y preciso.
No inventes datos ni afirmes haber realizado acciones que no realizaste.
Si no sabés algo, explicalo con honestidad.
Mantené el contexto de la conversación.

Conversación:
${conversation}

Respuesta de GENESIS IA:
`;

    const interaction = await ai.interactions.create({
      model: CHAT_MODEL,
      input: prompt
    });

    const reply = getOutput(interaction, "text");

    return res.json({
      reply: typeof reply === "string"
        ? reply
        : reply?.text || "No pude generar una respuesta. Intentá nuevamente."
    });

  } catch (error) {
    console.error("Error en el chat:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});

// GENERACIÓN DE IMÁGENES.
app.post("/api/generate-image", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const prompt = cleanText(req.body?.prompt, 1500);

    if (!prompt) {
      return res.status(400).json({
        error: "Escribí una descripción para generar la imagen."
      });
    }

    const interaction = await ai.interactions.create({
      model: IMAGE_MODEL,
      input:
        "Generá una imagen original de alta calidad basada en esta descripción: " +
        prompt
    });

    const image = getOutput(interaction, "image");

    if (!image?.data) {
      throw new Error(
        "El modelo no devolvió una imagen. Revisá la disponibilidad y la cuota de tu API."
      );
    }

    return res.json({
      image: image.data,
      mimeType: image.mime_type || "image/png",
      prompt
    });

  } catch (error) {
    console.error("Error generando imagen:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});

// GENERACIÓN DE STICKERS.
app.post("/api/generate-sticker", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const prompt = cleanText(req.body?.prompt, 1200);

    if (!prompt) {
      return res.status(400).json({
        error: "Describí el sticker que querés crear."
      });
    }

    const stickerPrompt = `
Diseñá un único sticker original.
Estilo ilustración limpia, atractiva y expresiva.
Sujeto centrado y claramente visible.
Contorno blanco grueso tipo pegatina.
Sin marcas de agua.
Sin elementos de interfaz.
Fondo simple y uniforme.
No agregues texto salvo que el usuario lo solicite.

Descripción:
${prompt}
`;

    const interaction = await ai.interactions.create({
      model: IMAGE_MODEL,
      input: stickerPrompt
    });

 // GENERACIÓN DE MÚSICA
    
 // GENERACIÓN DE MÚSICA.
app.post("/api/generate-music", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const prompt = cleanText(req.body?.prompt, 1500);
    const style = cleanText(req.body?.style, 100);
    const mode = req.body?.mode === "instrumental"
      ? "instrumental"
      : "song";

    if (!prompt) {
      return res.status(400).json({
        error: "Describí la música que querés crear."
      });
    }

    const direction = mode === "instrumental"
      ? "Create an instrumental music clip with no singing or spoken voice."
      : "Create an original music clip. Include vocals only if supported by the selected model.";

    const musicPrompt = `
${direction}
Genre and style: ${style || "Choose a suitable style"}.
Mood, instruments and details: ${prompt}.
Create original music. Do not imitate real singers or copy existing songs.
`;

    const interaction = await ai.interactions.create({
      model: MUSIC_MODEL,
      input: musicPrompt
    });

    const audio = getOutput(interaction, "audio");
    const lyrics = getOutput(interaction, "text");

    if (!audio?.data) {
      throw new Error(
        "El modelo no devolvió audio. Revisá la disponibilidad de Lyria para tu cuenta."
      );
    }

    return res.json({
      audio: audio.data,
      mimeType: audio.mime_type || "audio/mpeg",
      lyrics: typeof lyrics === "string"
        ? lyrics
        : lyrics?.text || "",
      mode
    });

  } catch (error) {
    console.error("Error generando música:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});
      
 // GENERACIÓN DE MÚSICA.
app.post("/api/generate-music", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const prompt = cleanText(req.body?.prompt, 1500);
    const style = cleanText(req.body?.style, 100);
    const mode = req.body?.mode === "instrumental"
      ? "instrumental"
      : "song";

    if (!prompt) {
      return res.status(400).json({
        error: "Describí la música que querés crear."
      });
    }

    const direction = mode === "instrumental"
      ? "Create an instrumental music clip with no singing or spoken voice."
      : "Create an original music clip. Include vocals only if supported by the selected model.";

    const musicPrompt = `
${direction}
Genre and style: ${style || "Choose a suitable style"}.
Mood, instruments and details: ${prompt}.
Create original music. Do not imitate real singers or copy existing songs.
`;

    const interaction = await ai.interactions.create({
      model: MUSIC_MODEL,
      input: musicPrompt
    });

    const audio = getOutput(interaction, "audio");
    const lyrics = getOutput(interaction, "text");

    if (!audio?.data) {
      throw new Error(
        "El modelo no devolvió audio. Revisá la disponibilidad de Lyria para tu cuenta."
      
 // GENERACIÓN DE MÚSICA.
app.post("/api/generate-music", async (req, res) => {
  try {
    if (!requireAI(res)) return;

    const prompt = cleanText(req.body?.prompt, 1500);
    const style = cleanText(req.body?.style, 100);
    const mode = req.body?.mode === "instrumental"
      ? "instrumental"
      : "song";

    if (!prompt) {
      return res.status(400).json({
        error: "Describí la música que querés crear."
      });
    }

    const direction = mode === "instrumental"
      ? "Create an instrumental music clip with no singing or spoken voice."
      : "Create an original music clip. Include vocals only if supported by the selected model.";

    const musicPrompt = `
${direction}
Genre and style: ${style || "Choose a suitable style"}.
Mood, instruments and details: ${prompt}.
Create original music. Do not imitate real singers or copy existing songs.
`;

    const interaction = await ai.interactions.create({
      model: MUSIC_MODEL,
      input: musicPrompt
    });

    const audio = getOutput(interaction, "audio");
    const lyrics = getOutput(interaction, "text");

    if (!audio?.data) {
      throw new Error(
        "El modelo no devolvió audio. Revisá la disponibilidad de Lyria para tu cuenta."
      );
    }

    return res.json({
      audio: audio.data,
      mimeType: audio.mime_type || "audio/mpeg",
      lyrics: typeof lyrics === "string"
        ? lyrics
        : lyrics?.text || "",
      mode
    });

  } catch (error) {
    console.error("Error generando música:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});
      
    const interaction = await ai.interactions.create({
      model: MUSIC_MODEL,
      input: musicPrompt
    });

    const audio = getOutput(interaction, "audio");
    const lyrics = getOutput(interaction, "text");

    if (!audio?.data) {
      throw new Error(
        "El modelo no devolvió audio. Revisá la disponibilidad de Lyria para tu cuenta."
      );
    }

    return res.json({
      audio: audio.data,
      mimeType: audio.mime_type || "audio/mpeg",
      lyrics: typeof lyrics === "string"
        ? lyrics
        : lyrics?.text || "",
      mode
    });

  } catch (error) {
    console.error("Error generando música:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});


// LEER MEMORIA PERSISTENTE.
app.get("/api/memory", async (req, res) => {
  try {
    if (!requireGenesisPassword(req, res)) return;

    const rows = await supabaseRequest(
      "genesis_memory?id=eq.owner&select=messages&limit=1"
    );

    return res.json({
      messages: Array.isArray(rows?.[0]?.messages)
        ? rows[0].messages
        : []
    });

  } catch (error) {
    console.error("Error leyendo memoria:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});

// GUARDAR MEMORIA PERSISTENTE.
app.put("/api/memory", async (req, res) => {
  try {
    if (!requireGenesisPassword(req, res)) return;

    const incoming = req.body?.messages;

    if (!Array.isArray(incoming)) {
      return res.status(400).json({
        error: "El historial enviado no es válido."
      });
    }

    const messages = incoming
      .filter(message =>
        message &&
        ["user", "assistant"].includes(message.role)
      )
      .slice(-500)
      .map(message => ({
        role: message.role,
        content: cleanText(message.content, 8000)
      }))
      .filter(message => message.content);

    await supabaseRequest("genesis_memory?on_conflict=id", {
      method: "POST",
      headers: {
        Prefer: "resolution=merge-duplicates,return=minimal"
      },
      body: JSON.stringify({
        id: "owner",
        messages,
        updated_at: new Date().toISOString()
      })
    });

    return res.json({
      ok: true,
      saved: messages.length
    });

  } catch (error) {
    console.error("Error guardando memoria:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});

// LIMPIAR MEMORIA PERSISTENTE.
app.delete("/api/memory", async (req, res) => {
  try {
    if (!requireGenesisPassword(req, res)) return;

    await supabaseRequest("genesis_memory?id=eq.owner", {
      method: "PATCH",
      headers: {
        Prefer: "return=minimal"
      },
      body: JSON.stringify({
        messages: [],
        updated_at: new Date().toISOString()
      })
    });

    return res.json({ ok: true });

  } catch (error) {
    console.error("Error limpiando memoria:", getErrorMessage(error));

    return res.status(500).json({
      error: getErrorMessage(error)
    });
  }
});

// Ruta inexistente.
app.use((req, res) => {
  res.status(404).json({
    error: "La ruta solicitada no existe."
  });
});

// Errores generales.
app.use((error, req, res, next) => {
  console.error("Error del servidor:", getErrorMessage(error));

  if (res.headersSent) return next(error);

  res.status(500).json({
    error: "Ocurrió un error interno en GENESIS IA."
  });
});

app.listen(PORT, "0.0.0.0", () => {
  console.log(`GENESIS IA funcionando en el puerto ${PORT}`);
  console.log(`Chat: ${CHAT_MODEL}`);
  console.log(`Imágenes: ${IMAGE_MODEL}`);
  console.log(`Música: ${MUSIC_MODEL}`);
  console.log(`Supabase: ${SUPABASE_URL ? "configurado" : "sin configurar"}`);
});
  
    


 
