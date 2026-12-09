import makeWASocket, {
  useMultiFileAuthState,
  DisconnectReason,
} from "@whiskeysockets/baileys";
import pino from "pino";
import http from "http";

const NUMERO = process.env.NUMERO; // ex: 5511999999999
const API_KEY = process.env.GEMINI_API_KEY;
const MODELO = process.env.MODELO || "gemini-flash-latest";
const AUTH_DIR = process.env.AUTH_DIR || "auth";
const PROMPT =
  process.env.PROMPT ||
  "Você responde mensagens de WhatsApp em nome do dono do número, de forma curta, natural e educada, em português.";

const historico = {};

// Servidor simples para o Railway saber que o app está vivo
http.createServer((_, res) => res.end("ok")).listen(process.env.PORT || 3000);

async function perguntarIA(jid, texto) {
  const h = (historico[jid] ||= []);
  h.push({ role: "user", content: texto });
  if (h.length > 20) h.splice(0, h.length - 20);
  while (h.length && h[0].role !== "user") h.shift();

  try {
    const r = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${MODELO}:generateContent`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-goog-api-key": API_KEY,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: PROMPT }] },
          contents: h.map((m) => ({
            role: m.role === "assistant" ? "model" : "user",
            parts: [{ text: m.content }],
          })),
          generationConfig: { maxOutputTokens: 500 },
        }),
      }
    );
    const d = await r.json();
    const resp = d.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!resp) {
      console.log("Erro da API:", JSON.stringify(d));
      h.pop();
      return "Não consegui responder agora.";
    }
    h.push({ role: "assistant", content: resp });
    return resp;
  } catch (e) {
    console.log("Erro:", e.message);
    h.pop();
    return "Não consegui responder agora.";
  }
}

async function iniciar() {
  const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
  const sock = makeWASocket({
    auth: state,
    logger: pino({ level: "silent" }),
    printQRInTerminal: false,
  });

  if (!sock.authState.creds.registered) {
    setTimeout(async () => {
      try {
        const code = await sock.requestPairingCode(NUMERO);
        console.log("CODIGO DE PAREAMENTO:", code);
      } catch (e) {
        console.log("Erro ao gerar código:", e.message);
      }
    }, 3000);
  }

  sock.ev.on("creds.update", saveCreds);

  sock.ev.on("connection.update", ({ connection, lastDisconnect }) => {
    if (connection === "open") console.log("Conectado!");
    if (connection === "close") {
      const code = lastDisconnect?.error?.output?.statusCode;
      if (code !== DisconnectReason.loggedOut) {
        setTimeout(iniciar, 3000);
      } else {
        console.log("Sessão encerrada. Apague a pasta da sessão e refaça o pareamento.");
      }
    }
  });

  sock.ev.on("messages.upsert", async ({ messages, type }) => {
    if (type !== "notify") return;
    const m = messages[0];
    if (!m?.message || m.key.fromMe) return;
    const jid = m.key.remoteJid;
    if (jid.endsWith("@g.us") || jid === "status@broadcast") return;
    const texto =
      m.message.conversation || m.message.extendedTextMessage?.text;
    if (!texto) return;

    await sock.sendPresenceUpdate("composing", jid);
    const resp = await perguntarIA(jid, texto);
    await sock.sendMessage(jid, { text: resp });
  });
}

iniciar();
