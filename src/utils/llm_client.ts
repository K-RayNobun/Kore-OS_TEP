
const REQUEST_TIMEOUT_MS = 120_000;
const MAX_ERROR_BODY_CHARS = 500;

/** Provider error bodies are truncated: they are logged and shown to operators. */
function errorBody(text: string): string {
  return text.length > MAX_ERROR_BODY_CHARS ? `${text.slice(0, MAX_ERROR_BODY_CHARS)}...` : text;
}

export async function callGemini(apiKey: string, prompt: string): Promise<string> {
  // The key travels in a header: a URL query string ends up in proxy and access logs.
  const url = "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": apiKey },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: prompt
              }
            ]
          }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Gemini API error ${response.status}: ${errorBody(errorText)}`);
    }

    const data = await response.json();
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) {
      throw new Error("Gemini returned empty response");
    }
    return text;
  } catch (error: any) {
    if (error?.name === "AbortError") throw new Error("Model request timed out");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function callZhipu(apiKey: string, prompt: string): Promise<string> {
  const url = "https://api.z.ai/api/paas/v4/chat/completions";
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Accept-Language": "en-US,en",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model: "glm-4.5-flash",
        messages: [
          {
            role: "user",
            content: prompt
          }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Zhipu API error ${response.status}: ${errorBody(errorText)}`);
    }

    const data = await response.json();
    const text = data.choices?.[0]?.message?.content;
    if (!text) {
      throw new Error("Zhipu returned empty response");
    }
    return text;
  } catch (error: any) {
    if (error?.name === "AbortError") throw new Error("Model request timed out");
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
