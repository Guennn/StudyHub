import express from "express";
import dotenv from "dotenv";
import cors from "cors";

dotenv.config();

const app = express();
const PORT = Number(process.env.PORT || 3001);

app.use(cors());
app.use(express.json({ limit: "10mb" }));

const requestBuckets = new Map();
const AI_RATE_LIMIT = Math.max(5, Number(process.env.AI_REQUESTS_PER_MINUTE || 30));
app.use(["/api/generate-reviewer", "/api/generate-flashcards", "/api/generate-quiz", "/api/study-chat", "/api/generate-notes"], (req, res, next) => {
  const ip = req.ip || req.socket?.remoteAddress || "unknown";
  const now = Date.now();
  let bucket = requestBuckets.get(ip);
  if (!bucket || now - bucket.startedAt >= 60000) bucket = { startedAt: now, count: 0 };
  bucket.count += 1;
  requestBuckets.set(ip, bucket);
  if (bucket.count > AI_RATE_LIMIT) {
    return res.status(429).json({ error: "Too many AI requests in a short time. Please wait a minute and try again." });
  }
  // Periodically prune stale entries to keep the in-memory map bounded.
  if (requestBuckets.size > 1000) {
    for (const [key, value] of requestBuckets) if (now - value.startedAt > 120000) requestBuckets.delete(key);
  }
  next();
});

const SETTINGS = {
  maxTextLength: Number(process.env.MAX_TEXT_LENGTH || 150000),
  timeout: Number(process.env.AI_TIMEOUT || 45000),
  ollamaTimeout: Number(process.env.OLLAMA_TIMEOUT || 90000),
  retries: Math.max(0, Number(process.env.AI_RETRIES || 1)),
  circuitThreshold: Math.max(1, Number(process.env.AI_CIRCUIT_THRESHOLD || 2)),
  circuitCooldown: Math.max(10000, Number(process.env.AI_CIRCUIT_COOLDOWN || 60000)),
  geminiModel: process.env.GEMINI_MODEL || "gemini-3.8-flash",
  groqModel: process.env.GROQ_MODEL || "llama-3.3-70b-versatile",
  openRouterModel: process.env.OPENROUTER_MODEL || "openrouter/free",
  ollamaModel: process.env.OLLAMA_MODEL || "qwen2.5:3b",
  ollamaUrl: process.env.OLLAMA_URL || "http://localhost:11434",
};

// HELPERS

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithTimeout(url, options = {}, timeout = SETTINGS.timeout) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);

  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

function cleanText(text) {
  return String(text || "").trim();
}

function validateText(text) {
  if (!text || typeof text !== "string") {
    throw new Error("Please upload a file containing readable text.");
  }

  const cleaned = cleanText(text);

  if (!cleaned) {
    throw new Error("The uploaded file does not contain readable text.");
  }

  if (cleaned.length > SETTINGS.maxTextLength) {
    throw new Error(
      `Your text is too long. Maximum allowed is ${SETTINGS.maxTextLength.toLocaleString()} characters.`
    );
  }

  return cleaned;
}

function extractErrorMessage(error) {
  if (!error) return "Unknown error.";
  if (error.name === "AbortError") return "The request timed out.";
  return error.message || String(error);
}

function isRetryableError(error) {
  const message = extractErrorMessage(error).toLowerCase();
  // Rate limits, transient server errors, connection problems and timeouts can recover.
  return error?.retryable === true || /timeout|timed out|429|500|502|503|504|temporarily unavailable|network|fetch failed|connection refused|econn|socket/i.test(message);
}

// AI PROVIDERS

async function callGemini(prompt) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error("Gemini API key is not configured.");
  }

  const url =
    `https://generativelanguage.googleapis.com/v1beta/models/${SETTINGS.geminiModel}:generateContent` +
    `?key=${process.env.GEMINI_API_KEY}`;

  const response = await fetchWithTimeout(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { temperature: 0.4 },
      }),
    },
    SETTINGS.timeout
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data?.error?.message || `Gemini HTTP ${response.status}`);
  }

  const result =
    data?.candidates?.[0]?.content?.parts
      ?.map((part) => part.text || "")
      .join("") || "";

  if (!result.trim()) throw new Error("Gemini returned an empty response.");

  return result.trim();
}

async function callGroq(prompt) {
  if (!process.env.GROQ_API_KEY) {
    throw new Error("Groq API key is not configured.");
  }

  const response = await fetchWithTimeout(
    "https://api.groq.com/openai/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: SETTINGS.groqModel,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.4,
      }),
    },
    SETTINGS.timeout
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data?.error?.message || `Groq HTTP ${response.status}`);
  }

  const result = data?.choices?.[0]?.message?.content || "";

  if (!result.trim()) throw new Error("Groq returned an empty response.");

  return result.trim();
}

async function callOpenRouter(prompt) {
  if (!process.env.OPENROUTER_API_KEY) {
    throw new Error("OpenRouter API key is not configured.");
  }

  const response = await fetchWithTimeout(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
        "HTTP-Referer": "http://localhost:5173",
        "X-Title": "StudyHub",
      },
      body: JSON.stringify({
        model: SETTINGS.openRouterModel,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.4,
      }),
    },
    SETTINGS.timeout
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(
      data?.error?.message || `OpenRouter HTTP ${response.status}`
    );
  }

  const result = data?.choices?.[0]?.message?.content || "";

  if (!result.trim()) throw new Error("OpenRouter returned an empty response.");

  return result.trim();
}

async function callOllama(prompt) {
  const response = await fetchWithTimeout(
    `${SETTINGS.ollamaUrl}/api/chat`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: SETTINGS.ollamaModel,
        stream: false,
        messages: [{ role: "user", content: prompt }],
        options: { temperature: 0.4 },
      }),
    },
    SETTINGS.ollamaTimeout
  );

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(data?.error || `Ollama HTTP ${response.status}`);
  }

  const result = data?.message?.content || "";

  if (!result.trim()) throw new Error("Ollama returned an empty response.");

  return result.trim();
}

// FALLBACK SYSTEM WITH PROVIDER CIRCUIT BREAKERS
// A provider that repeatedly fails is temporarily skipped, then automatically retried later.
const providerStates = new Map();
const providerStats = new Map();

function getProviderState(name) {
  if (!providerStates.has(name)) {
    providerStates.set(name, { failures: 0, blockedUntil: 0, lastError: null, lastFailureAt: null, lastSuccessAt: null });
  }
  return providerStates.get(name);
}
function getProviderStats(name) {
  if (!providerStats.has(name)) providerStats.set(name, { calls: 0, successes: 0, failures: 0, totalMs: 0, lastDurationMs: null });
  return providerStats.get(name);
}

const providers = [
  { name: "Gemini", configured: () => Boolean(process.env.GEMINI_API_KEY), run: callGemini },
  { name: "Groq", configured: () => Boolean(process.env.GROQ_API_KEY), run: callGroq },
  { name: "OpenRouter", configured: () => Boolean(process.env.OPENROUTER_API_KEY), run: callOpenRouter },
  { name: "Ollama", configured: () => true, run: callOllama },
];

function providerStatus(provider) {
  const state = getProviderState(provider.name);
  const stats = getProviderStats(provider.name);
  const configured = provider.configured();
  const coolingDown = state.blockedUntil > Date.now();
  return {
    configured,
    status: !configured ? "not-configured" : coolingDown ? "cooldown" : "ready",
    cooldownRemainingMs: coolingDown ? state.blockedUntil - Date.now() : 0,
    failures: state.failures,
    lastError: state.lastError,
    lastFailureAt: state.lastFailureAt,
    lastSuccessAt: state.lastSuccessAt,
    calls: stats.calls,
    successes: stats.successes,
    totalFailures: stats.failures,
    averageDurationMs: stats.calls ? Math.round(stats.totalMs / stats.calls) : null,
    lastDurationMs: stats.lastDurationMs,
  };
}

async function generateWithFallback(prompt) {
  const errors = [];
  const skipped = [];

  for (const provider of providers) {
    if (!provider.configured()) {
      skipped.push(`${provider.name} (not configured)`);
      continue;
    }

    const state = getProviderState(provider.name);
    if (state.blockedUntil > Date.now()) {
      skipped.push(`${provider.name} (cooldown)`);
      console.log(`[StudyHub] Skipping ${provider.name}: circuit breaker cooldown.`);
      continue;
    }

    console.log(`[StudyHub] Trying ${provider.name}...`);
    let providerSucceeded = false;

    for (let attempt = 0; attempt <= SETTINGS.retries; attempt++) {
      const stats = getProviderStats(provider.name);
      const startedAt = Date.now();
      stats.calls += 1;
      try {
        const result = await provider.run(prompt);
        const duration = Date.now() - startedAt;
        stats.successes += 1;
        stats.totalMs += duration;
        stats.lastDurationMs = duration;
        state.failures = 0;
        state.blockedUntil = 0;
        state.lastError = null;
        state.lastSuccessAt = new Date().toISOString();
        providerSucceeded = true;
        console.log(`[StudyHub] SUCCESS: ${provider.name} (${duration}ms)`);
        return { result, provider: provider.name, providerDurationMs: duration };
      } catch (error) {
        const message = extractErrorMessage(error);
        const duration = Date.now() - startedAt;
        stats.failures += 1;
        stats.totalMs += duration;
        stats.lastDurationMs = duration;
        state.failures += 1;
        state.lastError = message.slice(0, 300);
        state.lastFailureAt = new Date().toISOString();
        console.error(`[StudyHub] ${provider.name} failed (attempt ${attempt + 1}): ${message}`);

        if (attempt < SETTINGS.retries && isRetryableError(error)) {
          await delay(Math.min(1500 * (attempt + 1), 4000));
          continue;
        }
        errors.push(`${provider.name}: ${message}`);
        break;
      }
    }

    if (!providerSucceeded && state.failures >= SETTINGS.circuitThreshold) {
      state.blockedUntil = Date.now() + SETTINGS.circuitCooldown;
      console.warn(`[StudyHub] Circuit breaker opened for ${provider.name} (${SETTINGS.circuitCooldown}ms).`);
    }
  }

  const detail = errors.length ? errors.join("\n") : "No configured provider was available.";
  throw new Error(`StudyHub's AI services are temporarily unavailable. Please try again shortly.\n\n${detail}`);
}

// JSON PARSING

function extractJson(text) {
  let cleaned = text.trim();
  cleaned = cleaned.replace(/^```(?:json)?\s*/i, "");
  cleaned = cleaned.replace(/\s*```$/i, "");

  try {
    return JSON.parse(cleaned);
  } catch {}

  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");

  if (start !== -1 && end > start) {
    try {
      return JSON.parse(cleaned.slice(start, end + 1));
    } catch {}
  }

  throw new Error("The AI did not return valid JSON.");
}

// REVIEWER

function createReviewerPrompt(text) {
  return `
You are StudyHub, an AI study assistant.

Create a detailed, well-organized study reviewer based ONLY on the uploaded material.

RULES:
- Do not invent facts.
- Explain difficult concepts in simple student-friendly language.
- Preserve important terms, definitions and details.
- Organize using Markdown headings, bullet points and tables when appropriate.
- Include examples when useful.
- Explain processes step by step.
- Avoid repetition and unnecessary introductions.

UPLOADED MATERIAL:

${text}
`;
}

// FLASHCARDS

function createFlashcardPrompt(text) {
  return `
You are StudyHub, an AI flashcard generator.

Create useful flashcards based ONLY on the material.

RULES:
- Focus on definitions, concepts, facts, processes, comparisons and key details.
- Do not invent information.
- Questions must be clear.
- Answers must be accurate and concise.
- Avoid duplicates.
- Return ONLY valid JSON without Markdown.

Format:
{
  "cards": [
    {
      "question": "Question here",
      "answer": "Answer here"
    }
  ]
}

MATERIAL:

${text}
`;
}

function validateCards(data) {
  let cards = Array.isArray(data)
    ? data
    : data?.cards || data?.flashcards || [];

  cards = cards
    .map((card) => ({
      question: cleanText(card?.question || card?.front || card?.Q),
      answer: cleanText(card?.answer || card?.back || card?.A),
    }))
    .filter((card) => card.question && card.answer);

  const seen = new Set();

  cards = cards.filter((card) => {
    const key = card.question.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  if (!cards.length) throw new Error("No valid flashcards were generated.");

  return cards;
}

// QUIZZES

function createQuizPrompt(text, settings = {}) {
  const count = Math.max(1, Math.min(30, Number(settings.count || 10)));
  const type = settings.type || "multiple-choice";

  let instructions = "";

  if (type === "multiple-choice") {
    instructions = `
Each question must have exactly 4 options.
The correctAnswer must exactly match one option.
`;
  } else if (type === "true-false") {
    instructions = `
Each question must have exactly two options: "True" and "False".
The correctAnswer must be either "True" or "False".
`;
  } else if (type === "identification") {
    instructions = `
Each question must be an identification question.
Use an empty options array.
The correctAnswer must be a short word, phrase or definition.
`;
  } else {
    instructions = `
Create a mixed quiz containing multiple choice, true/false and identification questions.
`;
  }

  return `
You are StudyHub, a quiz creator.

Generate ${count} quiz questions based ONLY on the study material.
${instructions}

RULES:
- Questions must be clear and student-friendly.
- Avoid duplicate questions.
- Do not invent information.
- Provide a short explanation for each answer.
- Use the exact format below.
- Return ONLY valid JSON, no Markdown code fences.

{
  "questions": [
    {
      "question": "Question here",
      "type": "multiple-choice",
      "options": ["A", "B", "C", "D"],
      "correctAnswer": "Correct option",
      "explanation": "Why the answer is correct."
    }
  ]
}

MATERIAL:

${text}
`;
}

function validateQuiz(data) {
  const questions = data?.questions || data?.quiz || [];

  const validated = questions
    .map((item) => ({
      question: cleanText(item?.question),
      type: cleanText(item?.type || "multiple-choice"),
      options: Array.isArray(item?.options) ? item.options.map(String) : [],
      correctAnswer: cleanText(item?.correctAnswer || item?.answer),
      explanation: cleanText(item?.explanation),
    }))
    .filter((item) => item.question && item.correctAnswer);

  if (!validated.length) throw new Error("No valid quiz questions generated.");

  return validated;
}

// STUDY CHAT

function createChatPrompt(text, question, history = []) {
  const conversation = Array.isArray(history)
    ? history.slice(-8).map((item) =>
        `${item.role === "assistant" ? "StudyHub" : "Student"}: ${String(item.content || "").slice(0, 3000)}`
      ).join("\n")
    : "";

  return `
You are StudyHub, a friendly AI tutor.

Answer the student's question using the study material provided.
- Explain in simple student-friendly language.
- Use examples when helpful.
- If the answer is not in the material, say so clearly.
- Do not pretend unsupported information is in the uploaded material.
- You may explain general concepts but distinguish them from the material.
- Keep answers helpful, clear and organized.

CONVERSATION:
${conversation}

STUDENT QUESTION:
${question}

STUDY MATERIAL:
${text}
`;
}

// API HEALTH

app.get("/api/health", async (req, res) => {
  let ollamaStatus = "unreachable";
  try {
    const response = await fetchWithTimeout(`${SETTINGS.ollamaUrl}/api/tags`, {}, 5000);
    ollamaStatus = response.ok ? "online" : "error";
  } catch {
    ollamaStatus = "unreachable";
  }

  const providerDetails = Object.fromEntries(providers.map((provider) => [provider.name.toLowerCase(), providerStatus(provider)]));
  providerDetails.ollama.localStatus = ollamaStatus;
  res.json({
    status: "online",
    service: "StudyHub API",
    providers: {
      gemini: Boolean(process.env.GEMINI_API_KEY),
      groq: Boolean(process.env.GROQ_API_KEY),
      openrouter: Boolean(process.env.OPENROUTER_API_KEY),
      ollama: ollamaStatus,
    },
    providerDetails,
    settings: {
      maxTextLength: SETTINGS.maxTextLength,
      timeout: SETTINGS.timeout,
      ollamaTimeout: SETTINGS.ollamaTimeout,
      retries: SETTINGS.retries,
      circuitThreshold: SETTINGS.circuitThreshold,
      circuitCooldownMs: SETTINGS.circuitCooldown,
    },
  });
});

// GENERATE REVIEWER

app.post("/api/generate-reviewer", async (req, res) => {
  try {
    const text = validateText(req.body?.text);
    const { result, provider } = await generateWithFallback(createReviewerPrompt(text));

    res.json({ reviewer: result, provider });
  } catch (error) {
    console.error("[Reviewer]", error.message);
    res.status(500).json({ error: error.message || "Failed to generate reviewer." });
  }
});

// GENERATE FLASHCARDS

app.post("/api/generate-flashcards", async (req, res) => {
  try {
    const text = validateText(req.body?.text);
    const { result, provider } = await generateWithFallback(createFlashcardPrompt(text));
    const cards = validateCards(extractJson(result));

    res.json({ cards, provider });
  } catch (error) {
    console.error("[Flashcards]", error.message);
    res.status(500).json({ error: error.message || "Failed to generate flashcards." });
  }
});

// GENERATE QUIZ

app.post("/api/generate-quiz", async (req, res) => {
  try {
    const text = validateText(req.body?.text);
    const settings = req.body?.settings || {};
    const prompt = createQuizPrompt(text, settings);
    const { result, provider } = await generateWithFallback(prompt);
    const questions = validateQuiz(extractJson(result));

    res.json({ questions, provider });
  } catch (error) {
    console.error("[Quiz]", error.message);
    res.status(500).json({ error: error.message || "Failed to generate quiz." });
  }
});

// AI STUDY CHAT

app.post("/api/study-chat", async (req, res) => {
  try {
    const text = validateText(req.body?.text);
    const question = cleanText(req.body?.question);

    if (!question) {
      throw new Error("Please enter a question.");
    }

    if (question.length > 5000) {
      throw new Error("Your question is too long.");
    }

    const history = Array.isArray(req.body?.history) ? req.body.history.slice(-8).map((item) => ({ role: item?.role === "assistant" ? "assistant" : "user", content: String(item?.content || "").slice(0, 3000) })) : [];
    const prompt = createChatPrompt(text, question, history);
    const { result, provider } = await generateWithFallback(prompt);

    res.json({ answer: result, provider });
  } catch (error) {
    console.error("[Study Chat]", error.message);
    res.status(500).json({ error: error.message || "Failed to answer." });
  }
});


// GENERATE STUDY NOTES
app.post("/api/generate-notes", async (req, res) => {
  try {
    const text = validateText(req.body?.text);
    const style = String(req.body?.style || "short");
    const styleInstructions = {
      short: "Create short, concise note-taking bullets. Keep only key concepts, facts, definitions, and important examples. Avoid filler and repetition.",
      detailed: "Create a detailed but organized study reviewer. Use headings and subheadings, explain concepts clearly, include key definitions and examples present in the material, and preserve important details.",
      terms: "Extract the important key terms and concepts. Format each as term followed by a concise definition. Include a brief context/example only when useful and supported by the source.",
      handwritten: "Create notes that are easy for a student to copy by hand. Use clear headings, short bullet points, concise explanations, simple wording, and important terms. Avoid long paragraphs.",
    };
    const instruction = styleInstructions[style] || styleInstructions.short;
    const prompt = `You are StudyHub, a careful study-notes assistant. Create study notes based ONLY on the source material below. Do not invent facts or add unsupported information. If the source is unclear or incomplete, indicate this briefly.\n\nFORMAT INSTRUCTIONS: ${instruction}\n\nUse Markdown with useful headings and bullets. Keep the result easy to study.\n\nSOURCE MATERIAL:\n${text}`;
    const { result, provider } = await generateWithFallback(prompt);
    res.json({ notes: result, provider });
  } catch (error) {
    console.error("[Note Maker]", error.message);
    res.status(500).json({ error: error.message || "Failed to generate study notes." });
  }
});

// 404

app.use((req, res) => {
  res.status(404).json({ error: "API endpoint not found." });
});

// SERVER ERROR

app.use((error, req, res, next) => {
  console.error("[Server]", error.message);
  res.status(500).json({ error: "An unexpected server error occurred." });
});

// START

app.listen(PORT, () => {
  console.log("--------------------------------------");
  console.log(" StudyHub AI Backend");
  console.log("--------------------------------------");
  console.log(` Server running at http://localhost:${PORT}`);
  console.log("");
  console.log(" AI PROVIDERS:");
  console.log(` Gemini: ${process.env.GEMINI_API_KEY ? "CONFIGURED" : "NOT CONFIGURED"}`);
  console.log(` Groq: ${process.env.GROQ_API_KEY ? "CONFIGURED" : "NOT CONFIGURED"}`);
  console.log(` OpenRouter: ${process.env.OPENROUTER_API_KEY ? "CONFIGURED" : "NOT CONFIGURED"}`);
  console.log(" Ollama: AVAILABLE FOR LOCAL CHECK");
  console.log("");
  console.log(" Fallback order: Gemini > Groq > OpenRouter > Ollama");
  console.log(` Circuit breaker: ${SETTINGS.circuitThreshold} failures / ${SETTINGS.circuitCooldown}ms cooldown`);
  console.log(` AI request guard: ${AI_RATE_LIMIT} requests/IP/minute`);
  console.log("--------------------------------------");
});