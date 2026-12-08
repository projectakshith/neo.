import { randomUUID } from "node:crypto";
import { config } from "../config.js";
import { CodexAuthProvider } from "../auth/providers/codex.js";
import { FileAuthStore } from "../auth/store.js";
import type {
  Adapter,
  ChatCompletionRequest,
  ChatMessage,
  ChatTool,
} from "./types.js";

export class CodexAdapter implements Adapter {
  public name = "codex";

  public supportsModel(model: string): boolean {
    const m = model.toLowerCase();
    const colon = m.indexOf(":");
    const base = colon !== -1 ? m.slice(0, colon) : m;
    return (
      base.startsWith("codex/") ||
      base === "codex" ||
      base.startsWith("gpt-6") ||
      base.startsWith("gpt-5.6") ||
      base.startsWith("gpt-5.5") ||
      base.startsWith("gpt-5.2") ||
      base === "gpt-reserve" ||
      (base.startsWith("gpt-") && !base.startsWith("gpt-oss-"))
    );
  }

  private normalizeModel(model: string, explicitEffort?: string): { model: string; effort: string } {
    let clean = model;
    if (clean.startsWith("codex/")) clean = clean.slice(6);

    let resolvedEffort = explicitEffort;
    const colonIndex = clean.lastIndexOf(":");
    if (colonIndex !== -1) {
      const suffix = clean.slice(colonIndex + 1).toLowerCase();
      if (["low", "medium", "high", "xhigh", "max", "ultra"].includes(suffix)) {
        resolvedEffort = suffix;
        clean = clean.slice(0, colonIndex);
      }
    }

    /* Trailing effort aliases like -high, -medium, -low */
    for (const eff of ["xhigh", "high", "medium", "low", "max", "ultra"]) {
      if (clean.endsWith(`-${eff}`)) {
        resolvedEffort = eff;
        clean = clean.slice(0, -eff.length - 1);
        break;
      }
    }

    if (clean === "codex" || !clean) clean = config.codex.defaultModel;

    if (!resolvedEffort) {
      if (["gpt-6.1-sol", "gpt-6-astra", "gpt-6.1-terra", "gpt-5.6-sol"].includes(clean)) {
        resolvedEffort = "low";
      } else {
        resolvedEffort = "medium";
      }
    }

    return { model: clean, effort: resolvedEffort };
  }

  public async handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void> {
    const creds = CodexAuthProvider.getCredentials();
    if (!creds) {
      throw new Error(
        "No active Codex ChatGPT session found in ~/.codex/auth.json. Run `codex login` or set CODEX_ACCESS_TOKEN."
      );
    }

    const inputEffort = req.reasoning_effort || req.effort || req.thinking?.effort;
    const { model, effort } = this.normalizeModel(req.model, inputEffort);
    const sessionId = req.prompt_cache_key || randomUUID();
    const installationId = randomUUID();

    /* Translate messages to Responses API input format */
    const input: Array<Record<string, unknown>> = [];

    const stringifyContent = (content: unknown): string => {
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content
          .map((part) => {
            if (typeof part === "string") return part;
            if (part && typeof part === "object" && "text" in part && typeof (part as any).text === "string") {
              return (part as any).text;
            }
            return "";
          })
          .join("");
      }
      return content ? String(content) : "";
    };

    const instructionsList: string[] = [];

    for (const msg of req.messages) {
      if (msg.role === "system" || (msg.role as string) === "developer") {
        if (msg.content) {
          const text = stringifyContent(msg.content);
          if (text) instructionsList.push(text);
        }
        continue;
      }

      if (msg.role === "tool") {
        input.push({
          type: "function_call_output",
          call_id: msg.tool_call_id || "",
          output: stringifyContent(msg.content),
        });
        continue;
      }

      if (msg.role === "assistant") {
        const parts: Array<Record<string, unknown>> = [];
        if (msg.content) {
          const text = stringifyContent(msg.content);
          if (text) {
            parts.push({
              type: "output_text",
              text,
            });
            input.push({
              type: "message",
              role: "assistant",
              content: parts.splice(0),
            });
          }
        }
        if (msg.tool_calls && msg.tool_calls.length > 0) {
          for (const tc of msg.tool_calls) {
            input.push({
              type: "function_call",
              call_id: tc.id,
              name: tc.function.name,
              arguments: tc.function.arguments,
            });
          }
        }
        continue;
      }

      /* User message */
      const userParts: Array<Record<string, unknown>> = [];
      if (typeof msg.content === "string") {
        userParts.push({
          type: "input_text",
          text: msg.content,
        });
      } else if (Array.isArray(msg.content)) {
        for (const item of msg.content as any[]) {
          if (typeof item === "string") {
            userParts.push({ type: "input_text", text: item });
          } else if (item?.type === "text" && typeof item.text === "string") {
            userParts.push({ type: "input_text", text: item.text });
          } else if (item?.type === "image_url") {
            userParts.push({
              type: "input_image",
              image_url: typeof item.image_url === "string" ? item.image_url : item.image_url?.url,
            });
          }
        }
      }

      if (userParts.length === 0) {
        userParts.push({
          type: "input_text",
          text: stringifyContent(msg.content),
        });
      }

      input.push({
        type: "message",
        role: "user",
        content: userParts,
      });
    }

    /* Convert tools to Responses schema */
    const tools = (req.tools || []).map((t: ChatTool) => ({
      type: "function",
      name: t.function.name,
      description: t.function.description || "",
      parameters: t.function.parameters || { type: "object", properties: {} },
    }));

    const instructions =
      instructionsList.length > 0
        ? instructionsList.join("\n\n")
        : "You are a helpful coding assistant.";

    const tokenLimit =
      typeof req.max_output_tokens === "number"
        ? req.max_output_tokens
        : typeof req.max_completion_tokens === "number"
        ? req.max_completion_tokens
        : typeof req.max_tokens === "number"
        ? req.max_tokens
        : undefined;

    const payload: Record<string, unknown> = {
      model,
      instructions,
      input,
      tools: tools.length > 0 ? tools : undefined,
      tool_choice: tools.length > 0 ? (req.tool_choice || "auto") : undefined,
      parallel_tool_calls: tools.length > 0 ? true : undefined,
      reasoning: { effort, summary: "auto" },
      max_output_tokens: tokenLimit !== undefined ? Math.max(16, tokenLimit) : undefined,
      store: false,
      stream: true,
      prompt_cache_key: req.prompt_cache_key,
    };

    const url = `${config.codex.baseUrl.replace(/\/+$/, "")}/codex/responses`;

    const res = await fetch(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.accessToken}`,
        "chatgpt-account-id": creds.accountId,
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        originator: "codex_cli_rs",
        session_id: sessionId,
        "x-codex-installation-id": installationId,
      },
      body: JSON.stringify(payload),
      signal,
    });

    if (!res.ok) {
      if (res.status === 401) {
        FileAuthStore.deleteProvider("codex");
        FileAuthStore.clearCache();
      }
      const errText = await res.text();
      let errMsg = `Codex upstream error (${res.status}): ${errText}`;
      try {
        const parsed = JSON.parse(errText);
        if (parsed.error?.type === "usage_limit_reached" && parsed.error?.resets_at) {
          const resetTime = new Date(parsed.error.resets_at * 1000).toLocaleTimeString();
          errMsg = `Codex usage limit reached for ${parsed.error.plan_type || "plus"} plan (resets at ${resetTime}).`;
        } else if (parsed.error?.message) {
          errMsg = `Codex upstream error (${res.status}): ${parsed.error.message}`;
        }
      } catch {}
      throw new Error(errMsg);
    }

    if (!res.body) {
      throw new Error("Codex upstream returned an empty response stream.");
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const completionId = `chatcmpl-${randomUUID()}`;
    const created = Math.floor(Date.now() / 1000);
    let toolCallIndex = 0;
    const activeToolCalls = new Map<string, { index: number; id: string; name: string; emittedArgs: string }>();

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
            const eventType = data.type;

            /* Text stream delta */
            if (eventType === "response.output_text.delta" && data.delta) {
              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: { content: data.delta },
                    finish_reason: null,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }

            /* Reasoning / thinking delta */
            if (
              (eventType === "response.reasoning.delta" ||
                eventType === "response.reasoning_text.delta" ||
                eventType === "response.thought.delta") &&
              data.delta
            ) {
              const chunk = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: { reasoning_content: data.delta },
                    finish_reason: null,
                  },
                ],
              };
              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }

            /* Reasoning output item with summaries */
            if (
              (eventType === "response.output_item.added" || eventType === "response.output_item.done") &&
              data.item?.type === "reasoning"
            ) {
              const summary = data.item.summary;
              if (Array.isArray(summary)) {
                for (const part of summary) {
                  const txt = part?.text || part?.summary_text || (typeof part === "string" ? part : "");
                  if (txt) {
                    const chunk = {
                      id: completionId,
                      object: "chat.completion.chunk",
                      created,
                      model,
                      choices: [{ index: 0, delta: { reasoning_content: txt }, finish_reason: null }],
                    };
                    onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
                  }
                }
              }
            }

            /* Tool call output item started */
            if (eventType === "response.output_item.added" && data.item?.type === "function_call") {
              const item = data.item;
              const idx = toolCallIndex++;
              const callId = item.call_id || item.id;
              const initialArgs = typeof item.arguments === "string" ? item.arguments : "";
              const active = { index: idx, id: callId, name: item.name, emittedArgs: initialArgs };
              activeToolCalls.set(item.id, active);
              if (item.call_id) activeToolCalls.set(item.call_id, active);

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
                          index: idx,
                          id: callId,
                          type: "function",
                          function: {
                            name: item.name,
                            arguments: initialArgs,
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

            /* Tool call argument deltas */
            if (eventType === "response.function_call_arguments.delta" && data.delta) {
              const key = data.item_id || data.call_id;
              const active = key ? activeToolCalls.get(key) : undefined;
              const idx = active ? active.index : 0;
              if (active) {
                active.emittedArgs += data.delta;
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
                          index: idx,
                          function: {
                            arguments: data.delta,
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

            /* Tool call argument complete (frequently sent on parallel calls without deltas) */
            if (eventType === "response.function_call_arguments.done" && typeof data.arguments === "string") {
              const key = data.item_id || data.call_id;
              const active = key ? activeToolCalls.get(key) : undefined;
              if (active) {
                let missing = "";
                if (!active.emittedArgs) {
                  missing = data.arguments;
                } else if (data.arguments.startsWith(active.emittedArgs)) {
                  missing = data.arguments.slice(active.emittedArgs.length);
                }
                if (missing) {
                  active.emittedArgs += missing;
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
                              index: active.index,
                              function: {
                                arguments: missing,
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
            }

            /* Tool call item completed */
            if (eventType === "response.output_item.done" && data.item?.type === "function_call") {
              const item = data.item;
              const key = item.id || item.call_id;
              const active = key ? activeToolCalls.get(key) : undefined;
              const fullArgs = typeof item.arguments === "string" ? item.arguments : "";
              if (active && fullArgs) {
                let missing = "";
                if (!active.emittedArgs) {
                  missing = fullArgs;
                } else if (fullArgs.startsWith(active.emittedArgs)) {
                  missing = fullArgs.slice(active.emittedArgs.length);
                }
                if (missing) {
                  active.emittedArgs += missing;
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
                              index: active.index,
                              function: {
                                arguments: missing,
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
            }

            /* Response completed with exact usage accounting */
            if (eventType === "response.completed") {
              const resp = data.response;
              if (Array.isArray(resp?.output)) {
                for (const outItem of resp.output) {
                  if (outItem?.type === "function_call" && outItem.arguments) {
                    const key = outItem.id || outItem.call_id;
                    const active = key ? activeToolCalls.get(key) : undefined;
                    if (active) {
                      let missing = "";
                      if (!active.emittedArgs) {
                        missing = outItem.arguments;
                      } else if (outItem.arguments.startsWith(active.emittedArgs)) {
                        missing = outItem.arguments.slice(active.emittedArgs.length);
                      }
                      if (missing) {
                        active.emittedArgs += missing;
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
                                    index: active.index,
                                    function: {
                                      arguments: missing,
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
                  }
                }
              }
              const u = resp?.usage;
              const hasTools = activeToolCalls.size > 0;

              const chunk: Record<string, unknown> = {
                id: completionId,
                object: "chat.completion.chunk",
                created,
                model,
                choices: [
                  {
                    index: 0,
                    delta: {},
                    finish_reason: hasTools ? "tool_calls" : "stop",
                  },
                ],
              };

              if (u) {
                chunk.usage = {
                  prompt_tokens: u.input_tokens || 0,
                  completion_tokens: u.output_tokens || 0,
                  total_tokens: u.total_tokens || 0,
                  reported: typeof u.input_tokens === "number" && typeof u.output_tokens === "number",
                  prompt_tokens_details: {
                    cached_tokens: u.input_tokens_details?.cached_tokens || 0,
                  },
                  completion_tokens_details: {
                    reasoning_tokens: u.output_tokens_details?.reasoning_tokens || 0,
                  },
                  cached_input_tokens: u.input_tokens_details?.cached_tokens,
                  reasoning_tokens: u.output_tokens_details?.reasoning_tokens,
                };
              } else {
                chunk.usage = { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0, reported: false };
              }

              onChunk(`data: ${JSON.stringify(chunk)}\n\n`);
            }
          } catch {
            /* Skip malformed JSON lines */
          }
        }
      }
    } finally {
      reader.releaseLock();
    }

    onChunk("data: [DONE]\n\n");
  }

  public async handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>> {
    let fullContent = "";
    let fullReasoning = "";
    const toolCalls: Array<{
      id: string;
      type: "function";
      function: { name: string; arguments: string };
    }> = [];
    let usage: Record<string, unknown> | undefined;

    await this.handleStream(
      req,
      (rawChunk) => {
        const lines = rawChunk.split("\n");
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:") || trimmed === "data: [DONE]") continue;
          try {
            const data = JSON.parse(trimmed.slice(5).trim());
            const delta = data.choices?.[0]?.delta;
            if (delta?.content) {
              fullContent += delta.content;
            }
            if (delta?.reasoning_content) {
              fullReasoning += delta.reasoning_content;
            }
            if (delta?.tool_calls) {
              for (const tc of delta.tool_calls) {
                const existing = toolCalls[tc.index];
                if (!existing) {
                  toolCalls[tc.index] = {
                    id: tc.id || "",
                    type: "function",
                    function: {
                      name: tc.function?.name || "",
                      arguments: tc.function?.arguments || "",
                    },
                  };
                } else {
                  if (tc.id) existing.id = tc.id;
                  if (tc.function?.name) existing.function.name = tc.function.name;
                  if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
                }
              }
            }
            if (data.usage) {
              usage = data.usage;
            }
          } catch {}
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
            ...(fullReasoning ? { reasoning_content: fullReasoning } : {}),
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
}
