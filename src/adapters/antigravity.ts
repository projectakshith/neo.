import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { TokenManager } from "../auth/tokenManager.js";
import { toGeminiSchema } from "./gemini-schema.js";
import type {
  Adapter,
  ChatCompletionRequest,
  ChatMessage,
  ChatTool,
} from "./types.js";

interface GooglePart {
  text?: string;
  inlineData?: {
    mimeType: string;
    data: string;
  };
  thought?: string | boolean;
  thoughtSignature?: string;
  thought_signature?: string;
  functionCall?: {
    name: string;
    args: Record<string, unknown>;
    id?: string;
  };
  functionResponse?: {
    name: string;
    response: Record<string, unknown>;
    id?: string;
  };
}

interface GoogleContent {
  role: "user" | "model";
  parts: GooglePart[];
}

export class AntigravityAdapter implements Adapter {
  public name = "antigravity";
  private static thoughtSignatureCache = new Map<string, string>();
  private static lastThoughtSignature?: string;
  private static callIdToNameCache = new Map<string, string>();

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    if (m.startsWith("claude/")) return false;
    return (
      m.startsWith("agy/") ||
      m.startsWith("antigravity/") ||
      m === "flash" ||
      m.startsWith("flash-") ||
      m === "flash_lite" ||
      m.startsWith("gemini-") ||
      m.startsWith("gpt-oss-") ||
      m === "claude-sonnet-4-6" ||
      m === "claude-opus-4-6-thinking" ||
      m === "claude-opus-4-6"
    );
  }

  private normalizeModel(model: string, explicitEffort?: string): string {
    let clean = model;
    if (clean.startsWith("agy/")) clean = clean.slice(4);
    if (clean.startsWith("antigravity/")) clean = clean.slice(12);

    let resolvedEffort = explicitEffort;
    const colonIndex = clean.lastIndexOf(":");
    if (colonIndex !== -1) {
      const suffix = clean.slice(colonIndex + 1).toLowerCase();
      if (["low", "medium", "high", "xhigh", "max"].includes(suffix)) {
        resolvedEffort = suffix;
        clean = clean.slice(0, colonIndex);
      }
    }

    if (clean.endsWith("-high")) {
      resolvedEffort = "high";
      clean = clean.slice(0, -5);
    } else if (clean.endsWith("-medium")) {
      resolvedEffort = "medium";
      clean = clean.slice(0, -7);
    } else if (clean.endsWith("-low")) {
      resolvedEffort = "low";
      clean = clean.slice(0, -4);
    }

    if (clean === "flash" || clean === "gemini-flash" || clean === "gemini-3.8-flash") {
      if (resolvedEffort === "high") return "gemini-3.8-flash-high";
      if (resolvedEffort === "medium") return "gemini-3.8-flash-medium";
      if (resolvedEffort === "low") return "gemini-3.8-flash-low";
      return "gemini-3.8-flash-tiered";
    }

    if (clean === "flash_lite" || clean === "flash-lite" || clean === "gemini-flash-lite") {
      return "gemini-3.5-flash-lite";
    }

    const aliases: Record<string, string> = {
      "gemini-3.8-flash-high": "gemini-3.8-flash-high",
      "gemini-3.8-flash-medium": "gemini-3.8-flash-medium",
      "gemini-3.8-flash-low": "gemini-3.8-flash-low",
      "gemini-3.8-flash-tiered": "gemini-3.8-flash-tiered",
      "gemini-3-flash": "gemini-3-flash",
      "gemini-3.5-flash-lite": "gemini-3.5-flash-lite",
      "gemini-pro": "gemini-3.8-flash-tiered",
      "claude-opus": "claude-opus-4-6-thinking",
      "claude-opus-4-6": "claude-opus-4-6-thinking",
      "claude-opus-4-6-thinking": "claude-opus-4-6-thinking",
      "claude-sonnet": "claude-sonnet-4-6",
      "claude-sonnet-4-6": "claude-sonnet-4-6",
      "gpt-oss-120b": "gpt-oss-120b-medium",
      "gpt-oss-120b-medium": "gpt-oss-120b-medium",
    };

    return aliases[clean] || clean;
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const accessToken = await TokenManager.getAccessToken();
    const inputEffort = req.reasoning_effort || req.effort || req.thinking?.effort;
    const model = this.normalizeModel(req.model, inputEffort);
    const requestId = randomUUID();
    const promptId = randomUUID();
    const trajectoryId = randomUUID();

    const { contents, systemInstruction } = this.convertMessages(req.messages);

    const payload: Record<string, unknown> = {
      project: config.antigravity.projectId,
      model,
      requestId,
      userPromptId: promptId,
      request: {
        contents,
      },
    };

    const innerRequest = payload.request as Record<string, unknown>;

    if (systemInstruction) {
      innerRequest.systemInstruction = {
        parts: [{ text: systemInstruction }],
      };
    }

    if (req.tools && req.tools.length > 0) {
      /* Google validates this payload for every routed model, and its Schema
       * proto rejects full JSON Schema keywords such as `const`. */
      innerRequest.tools = [
        {
          functionDeclarations: req.tools.map((t: ChatTool) => ({
            name: t.function.name,
            description: t.function.description || "",
            parameters: toGeminiSchema(t.function.parameters ?? { type: "object", properties: {} }),
          })),
        },
      ];
    }

    const generationConfig: Record<string, unknown> = {};
    if (typeof req.max_tokens === "number") {
      generationConfig.maxOutputTokens = req.max_tokens;
    } else if (typeof req.max_completion_tokens === "number") {
      generationConfig.maxOutputTokens = req.max_completion_tokens;
    }
    if (typeof req.temperature === "number") {
      generationConfig.temperature = req.temperature;
    }
    if (typeof req.top_p === "number") {
      generationConfig.topP = req.top_p;
    }

    /* Configure thinkingConfig: always enable includeThoughts so reasoning text is streamed to clients */
    const isGeminiModel = model.includes("gemini") || model.includes("flash");
    const thinkingBudget =
      typeof req.thinking?.budget_tokens === "number"
        ? req.thinking.budget_tokens
        : inputEffort === "low"
        ? 1024
        : inputEffort === "medium"
        ? 4096
        : inputEffort === "high" || inputEffort === "xhigh" || inputEffort === "max"
        ? 8192
        : undefined;

    if (isGeminiModel) {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        ...(thinkingBudget !== undefined ? { thinkingBudget } : {}),
      };
    } else if (typeof req.thinking?.budget_tokens === "number") {
      generationConfig.thinkingConfig = {
        includeThoughts: true,
        thinkingBudget: req.thinking.budget_tokens,
      };
    }

    if (Object.keys(generationConfig).length > 0) {
      innerRequest.generationConfig = generationConfig;
    }

    const url = `${config.antigravity.endpoint}/v1internal:streamGenerateContent?alt=sse`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "Content-Type": "application/json",
        "User-Agent": config.antigravity.userAgent,
        "X-Aicode-Request-Id": requestId,
        "X-Aicode-Prompt-Id": promptId,
        "X-Aicode-Trajectory-Id": trajectoryId,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Antigravity upstream error (${res.status}): ${errText}`);
    }

    if (!res.body) {
      throw new Error("Antigravity upstream returned an empty response stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const completionId = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    let toolCallIndex = 0;

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split("\n");
        buffer = lines.pop() || "";

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) continue;

          const jsonStr = trimmed.slice(5).trim();
          if (!jsonStr) continue;

          try {
            const data = JSON.parse(jsonStr);

            /* Emit usageMetadata if provided by Google Cloud Code */
            const usageMetadata = data?.response?.usageMetadata;
            if (usageMetadata) {
              const usageChunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [],
                usage: {
                  prompt_tokens: usageMetadata.promptTokenCount || 0,
                  completion_tokens: usageMetadata.candidatesTokenCount || 0,
                  total_tokens: usageMetadata.totalTokenCount || 0,
                  prompt_tokens_details: {
                    cached_tokens: usageMetadata.cachedContentTokenCount || 0,
                  },
                  completion_tokens_details: {
                    reasoning_tokens: (usageMetadata as any).candidatesDetails?.reasoningTokenCount || (usageMetadata as any).reasoningTokenCount || 0,
                  },
                  cached_input_tokens: usageMetadata.cachedContentTokenCount || 0,
                  reasoning_tokens: (usageMetadata as any).candidatesDetails?.reasoningTokenCount || (usageMetadata as any).reasoningTokenCount || 0,
                },
              };
              onChunk(`data: ${JSON.stringify(usageChunk)}\n\n`);
            }

            const candidates = data?.response?.candidates || [];
            if (candidates.length === 0) continue;

            const candidate = candidates[0];
            const parts: GooglePart[] = candidate?.content?.parts || [];
            const finishReason = candidate?.finishReason;

            for (const part of parts) {
              const sig = (part as any).thoughtSignature || (part as any).thought_signature;
              if (sig) {
                AntigravityAdapter.lastThoughtSignature = sig;
              }

              /* Handle reasoning / thinking deltas */
              if (part.thought) {
                const thoughtText = typeof part.thought === "string" ? part.thought : part.text || "";
                if (thoughtText) {
                  const chunk = {
                    id: completionId,
                    object: "chat.completion.chunk",
                    created,
                    model,
                    choices: [
                      {
                        index: 0,
                        delta: { reasoning_content: thoughtText },
                        finish_reason: null,
                      },
                    ],
                  };
                  onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
                }
              }

              /* Handle regular content text */
              if (part.text && !part.thought) {
                const chunk = {
                  id: completionId,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [
                    {
                      index: 0,
                      delta: { content: part.text },
                      finish_reason: null,
                    },
                  ],
                };
                onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
              }

              /* Handle function / tool calls */
              if (part.functionCall) {
                const call = part.functionCall;
                const callId = call.id || `call_${randomUUID().slice(0, 8)}`;
                AntigravityAdapter.callIdToNameCache.set(callId, call.name);
                const callSig = sig || (part as any).thoughtSignature || (part as any).thought_signature || AntigravityAdapter.lastThoughtSignature;
                if (callSig) {
                  AntigravityAdapter.thoughtSignatureCache.set(callId, callSig);
                  AntigravityAdapter.lastThoughtSignature = callSig;
                }

                const chunk = {
                  id: completionId,
                  object: "chat.completion.chunk",
                  created,
                  model,
                  choices: [
                    {
                      index: 0,
                      delta: {
                        tool_calls: [
                          {
                            index: toolCallIndex++,
                            id: callId,
                            type: "function",
                            function: {
                              name: call.name,
                              arguments: JSON.stringify(call.args || {}),
                            },
                          },
                        ],
                      },
                      finish_reason: null,
                    },
                  ],
                };
                onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
              }
            }

            if (finishReason) {
              const mappedReason = finishReason === "STOP" ? "stop" : finishReason.toLowerCase();
              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {},
                    finish_reason: mappedReason,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }
          } catch {
            /* Ignore non-JSON malformed lines */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    /* Send [DONE] termination marker */
    onChunk("data: [DONE]\n\n");
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    let fullContent = "";
    let reasoningContent = "";
    const toolCalls: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }> = [];
    let usage: Record<string, unknown> | undefined;

    await this.handleStream(
      req,
      (chunk: string) => {
        if (!chunk.startsWith("data:")) return;
        const jsonStr = chunk.slice(5).trim();
        if (jsonStr === "[DONE]") return;
        try {
          const parsed = JSON.parse(jsonStr);
          const delta = parsed.choices?.[0]?.delta;
          if (delta?.content) fullContent += delta.content;
          if (delta?.reasoning_content) reasoningContent += delta.reasoning_content;
          if (delta?.tool_calls) {
            for (const tc of delta.tool_calls) {
              toolCalls.push({
                id: tc.id || `call_${randomUUID().slice(0, 8)}`,
                type: "function",
                function: {
                  name: tc.function?.name || "",
                  arguments: tc.function?.arguments || "{}",
                },
              });
            }
          }
          if (parsed.usage) {
            usage = parsed.usage;
          }
        } catch {
          /* Ignore parse error */
        }
      },
      signal
    );

    return {
      id: `chatcmpl-${randomUUID()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: req.model,
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: fullContent || null,
            reasoning_content: reasoningContent || undefined,
            tool_calls: toolCalls.length > 0 ? toolCalls : undefined,
          },
          finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
        },
      ],
      usage: usage || {
        prompt_tokens: 0,
        completion_tokens: 0,
        total_tokens: 0,
      },
    };
  }

  private convertMessages(messages: ChatMessage[]): {
    contents: GoogleContent[];
    systemInstruction?: string;
  } {
    const contents: GoogleContent[] = [];
    let systemInstruction = "";
    const callIdToName = new Map<string, string>();

    /* Index all assistant tool calls by id across conversation history */
    for (const msg of messages) {
      if (msg.role === "assistant" && msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          if (tc.id && tc.function?.name) {
            callIdToName.set(tc.id, tc.function.name);
          }
        }
      }
    }

    /* Identify which tool calls possess valid Gemini thought signatures */
    const signedCallIds = new Set<string>();
    for (const msg of messages) {
      if (msg.role === "assistant" && msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          if (tc.id && tc.function?.name) {
            callIdToName.set(tc.id, tc.function.name);
            const sig = AntigravityAdapter.thoughtSignatureCache.get(tc.id);
            if (sig) {
              signedCallIds.add(tc.id);
            }
          }
        }
      }
    }

    for (const msg of messages) {
      if (msg.role === "system" || (msg.role as string) === "developer") {
        const text =
          typeof msg.content === "string"
            ? msg.content
            : Array.isArray(msg.content)
            ? msg.content.map((c: any) => (typeof c === "string" ? c : c?.text || "")).join("")
            : String(msg.content || "");
        systemInstruction += (systemInstruction ? "\n" : "") + text;
        continue;
      }

      if (msg.role === "user") {
        const newParts = this.toUserParts(msg.content as unknown);
        const prevContent = contents[contents.length - 1];
        if (prevContent && prevContent.role === "user") {
          prevContent.parts.push(...newParts);
        } else {
          contents.push({
            role: "user",
            parts: newParts,
          });
        }
        continue;
      }

      if (msg.role === "assistant") {
        const parts: GooglePart[] = [];
        if (msg.content) {
          parts.push(...this.toUserParts(msg.content as unknown));
        }
        if (msg.tool_calls) {
          for (const tc of msg.tool_calls) {
            const sig = signedCallIds.has(tc.id)
              ? AntigravityAdapter.thoughtSignatureCache.get(tc.id)
              : undefined;

            /* Gemini requires a valid cryptographic thought signature on functionCall parts.
             * If the tool call originated from another model (Claude/Codex/local) without a Gemini
             * signature, serialize it as structured assistant text to preserve context without
             * triggering upstream 400 INVALID_ARGUMENT errors. */
            if (sig) {
              let parsedArgs = {};
              try {
                parsedArgs = JSON.parse(tc.function.arguments);
              } catch {
                parsedArgs = { raw: tc.function.arguments };
              }

              parts.push({
                functionCall: {
                  name: tc.function.name,
                  args: parsedArgs as Record<string, unknown>,
                  id: tc.id,
                },
                thoughtSignature: sig,
                thought_signature: sig,
              });
            } else {
              parts.push({
                text: `[Called tool ${tc.function.name} with arguments: ${tc.function.arguments}]`,
              });
            }
          }
        }
        if (parts.length > 0) {
          contents.push({ role: "model", parts });
        }
        continue;
      }

      if (msg.role === "tool") {
        let parsedResult: unknown = {};
        const contentStr =
          typeof msg.content === "string"
            ? msg.content
            : Array.isArray(msg.content)
            ? msg.content.map((c: any) => (typeof c === "string" ? c : c?.text || "")).join("")
            : String(msg.content || "");

        const toolName =
          msg.name ||
          (msg.tool_call_id ? callIdToName.get(msg.tool_call_id) : undefined) ||
          (msg.tool_call_id ? AntigravityAdapter.callIdToNameCache.get(msg.tool_call_id) : undefined) ||
          "tool_result";

        const isSigned = msg.tool_call_id ? signedCallIds.has(msg.tool_call_id) : false;

        if (isSigned) {
          try {
            parsedResult = JSON.parse(contentStr || "{}");
          } catch {
            parsedResult = { output: contentStr };
          }
          const response = parsedResult !== null && typeof parsedResult === "object" && !Array.isArray(parsedResult)
            ? parsedResult as Record<string, unknown>
            : { output: parsedResult };

          const part: GooglePart = {
            functionResponse: {
              name: toolName,
              response,
              id: msg.tool_call_id,
            },
          };

          /* Merge adjacent functionResponses into the same user turn for valid Gemini multi-turn proto */
          const prevContent = contents[contents.length - 1];
          if (prevContent && prevContent.role === "user" && prevContent.parts.every((p) => Boolean(p.functionResponse))) {
            prevContent.parts.push(part);
          } else {
            contents.push({
              role: "user",
              parts: [part],
            });
          }
        } else {
          /* Fallback for unsigned tool results (from Claude/Codex turns): emit as user text block */
          const textPart: GooglePart = {
            text: `[Result of tool ${toolName}]:\n${contentStr}`,
          };
          const prevContent = contents[contents.length - 1];
          if (prevContent && prevContent.role === "user" && !prevContent.parts.some((p) => Boolean(p.functionResponse))) {
            prevContent.parts.push(textPart);
          } else {
            contents.push({
              role: "user",
              parts: [textPart],
            });
          }
        }
      }
    }

    return { contents, systemInstruction };
  }

  private toUserParts(content: unknown): GooglePart[] {
    if (!Array.isArray(content)) {
      return [{ text: typeof content === "string" ? content : "" }];
    }
    const parts: GooglePart[] = [];
    for (const item of content as Array<Record<string, any>>) {
      if (item?.type === "text" && typeof item.text === "string") {
        parts.push({ text: item.text });
      } else if (item?.type === "image_url") {
        const url: string = item.image_url?.url ?? "";
        const match = /^data:([^;]+);base64,(.+)$/s.exec(url);
        if (match) {
          parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
        } else if (url) {
          parts.push({ text: `[image: ${url}]` });
        }
      }
    }
    return parts.length > 0 ? parts : [{ text: "" }];
  }
}
