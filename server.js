
import express from "express";
import { GoogleGenAI } from "@google/genai";

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static("."));

app.get("/health", (req, res) => {
  res.json({
    status: "ok",
    service: "GENESIS IA"
  });
});

app.post("/api/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        error: "Falta configurar GEMINI_API_KEY en Render."
      });
    }

    const ai = new GoogleGenAI({ apiKey });

    const messages = req.body.messages || [];

    const contents = messages
      .filter(m => ["user", "assistant"].includes(m.role))
      .slice(-20)
      .map(m => ({
        role: m.role === "assistant" ? "model" : "user",
        parts: [{ text: String(m.content || "") }]
      }))
      .filter(m => m.parts[0].text.trim() !== "");

    if (!contents.length) {
      return res.status(400).json({
        error: "No recibí ningún mensaje."
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-3.5-flash-lite",
      contents
    });

    return res.json({
      reply: response.text || "Gemini no devolvió texto."
    });

  } catch (error) {
    console.error("Error Gemini:", error);

    return res.status(500).json({
      error: error.message || "Error al comunicarse con Gemini."
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("GENESIS IA funcionando en puerto " + PORT);
});

 
