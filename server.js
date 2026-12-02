
import express from "express";
import { GoogleGenAI } from "@google/genai";

const app = express();
const PORT = process.env.PORT || 10000;

app.use(express.json({ limit: "1mb" }));
app.use(express.static("."));

app.get("/health", (req, res) => {
  res.json({ status: "ok", service: "GENESIS IA" });
});

app.post("/api/chat", async (req, res) => {
  try {
    const apiKey = process.env.GEMINI_API_KEY;

    if (!apiKey) {
      return res.status(500).json({
        error: "Falta configurar la clave de Gemini en Render."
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
      }));

    if (!contents.length) {
      return res.status(400).json({
        error: "No recibí ningún mensaje."
      });
    }

    const response = await ai.models.generateContent({
      model: "gemini-2.5-flash",
      contents
    });

    res.json({ reply: response.text });

  } catch (error) {
    console.error("Error Gemini:", error);
    res.status(500).json({
      error: "No se pudo obtener respuesta de Gemini."
    });
  }
});

app.listen(PORT, "0.0.0.0", () => {
  console.log("GENESIS IA funcionando en puerto " + PORT);
});
 import { GoogleGenAI } from "@google/genai"; 
