export interface LLMMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface LLMResponse {
  content: string;
  finish_reason?: string;
}

const REQUEST_TIMEOUT_MS = 60_000;
const MAX_ERROR_BODY_CHARS = 500;

export class LLMClient {
  constructor(
    private apiKey: string,
    private baseUrl: string,
    private model: string,
  ) {}

  async chat(messages: LLMMessage[]): Promise<LLMResponse> {
    // Without a timeout a hung provider blocks the conversation forever.
    const res = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.apiKey}`,
      },
      body: JSON.stringify({
        model: this.model,
        messages,
        temperature: 0.7,
        max_tokens: 1024,
      }),
    });

    if (!res.ok) {
      const text = await res.text();
      throw new Error(`LLM error ${res.status}: ${text.slice(0, MAX_ERROR_BODY_CHARS)}`);
    }

    const json = await res.json();
    const choice = json.choices?.[0];
    if (typeof choice?.message?.content !== 'string') {
      throw new Error('LLM returned no message content');
    }
    return {
      content: choice?.message?.content ?? '',
      finish_reason: choice?.finish_reason,
    };
  }
}
