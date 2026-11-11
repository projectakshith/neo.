export interface ChatMessage {
  role: "system" | "developer" | "user" | "assistant" | "tool";
  content?: string | Array<Record<string, any>> | null;
  name?: string;
  tool_calls?: Array<{
    id: string;
    type: "function";
    function: {
      name: string;
      arguments: string;
    };
  }>;
  tool_call_id?: string;
}

export interface ChatTool {
  type: "function";
  function: {
    name: string;
    description?: string;
    parameters?: Record<string, unknown>;
  };
}

export interface ChatCompletionRequest {
  model: string;
  messages: ChatMessage[];
  stream?: boolean;
  temperature?: number;
  top_p?: number;
  max_tokens?: number;
  max_completion_tokens?: number;
  max_output_tokens?: number;
  tools?: ChatTool[];
  tool_choice?: unknown;
  prompt_cache_key?: string;
  stream_options?: {
    include_usage?: boolean;
  };
  reasoning_effort?: "low" | "medium" | "high" | "xhigh" | "max" | string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max" | string;
  thinking?: {
    effort?: string;
    budget_tokens?: number;
    type?: string;
  };
}

export interface ChatCompletionChunkDelta {
  role?: string;
  content?: string;
  reasoning_content?: string;
  tool_calls?: Array<{
    index: number;
    id?: string;
    type?: "function";
    function?: {
      name?: string;
      arguments?: string;
    };
  }>;
}

export interface ChatCompletionChunk {
  id: string;
  object: "chat.completion.chunk";
  created: number;
  model: string;
  choices: Array<{
    index: number;
    delta: ChatCompletionChunkDelta;
    finish_reason: string | null;
  }>;
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
    reported?: boolean;
    cached_input_tokens?: number;
    cache_creation_input_tokens?: number;
    reasoning_tokens?: number;
  };
}

export interface Adapter {
  name: string;
  supportsModel(model: string): boolean;
  handleStream(
    req: ChatCompletionRequest,
    onChunk: (chunk: string) => void,
    signal?: AbortSignal
  ): Promise<void>;
  handleUnary(
    req: ChatCompletionRequest,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>>;
}
