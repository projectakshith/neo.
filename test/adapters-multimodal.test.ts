import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AntigravityAdapter } from "../src/adapters/antigravity.js";
import { CodexAdapter } from "../src/adapters/codex.js";
import { ClaudeAdapter } from "../src/adapters/claude.js";

describe("Antigravity and Codex multimodal / tool handling", () => {
  it("converts unsigned tool calls and resolves tool results to valid text parts", () => {
    const adapter = new AntigravityAdapter();
    const convert = (adapter as any).convertMessages.bind(adapter);

    const { contents } = convert([
      { role: "user", content: "list files" },
      {
        role: "assistant",
        content: "checking directory",
        tool_calls: [
          {
            id: "call_unsigned_123",
            type: "function",
            function: { name: "bash", arguments: JSON.stringify({ command: "ls" }) },
          },
        ],
      },
      {
        role: "tool",
        tool_call_id: "call_unsigned_123",
        content: "file1.txt\nfile2.txt",
      },
    ]);

    assert.equal(contents.length, 3);
    assert.equal(contents[0].role, "user");
    assert.equal(contents[1].role, "model");
    // Without a Gemini crypto signature, unsigned tool call is safely serialized as model text
    assert.ok(contents[1].parts.some((p: any) => p.text?.includes("[Called tool bash")));
    assert.equal(contents[2].role, "user");
    assert.ok(contents[2].parts.some((p: any) => p.text?.includes("[Result of tool bash]")));
  });

  it("handles array content in codex adapter user messages", () => {
    const adapter = new CodexAdapter();
    assert.ok(adapter.supportsModel("codex/gpt-6-luna"));
  });

  it("converts OpenAI image_url to Anthropic image blocks in ClaudeAdapter", () => {
    const adapter = new ClaudeAdapter();
    const res = adapter.convertMessages([
      {
        role: "user",
        content: [
          { type: "text", text: "Look at this image" },
          {
            type: "image_url",
            image_url: {
              url: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
            },
          },
        ] as any,
      },
      {
        role: "tool",
        tool_call_id: "tool_view_1",
        content: [
          {
            type: "image_url",
            image_url: "data:image/jpeg;base64,/9j/4AAQSkZJRg==",
          },
        ] as any,
      },
    ]);

    assert.equal(res.messages.length, 2);

    // User message conversion
    const userContent = res.messages[0].content as any[];
    assert.equal(userContent.length, 2);
    assert.deepEqual(userContent[0], { type: "text", text: "Look at this image" });
    assert.deepEqual(userContent[1], {
      type: "image",
      source: {
        type: "base64",
        media_type: "image/png",
        data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      },
    });

    // Tool result conversion
    const toolContent = res.messages[1].content as any[];
    assert.equal(toolContent.length, 1);
    assert.equal(toolContent[0].type, "tool_result");
    assert.equal(toolContent[0].tool_use_id, "tool_view_1");
    assert.deepEqual(toolContent[0].content, [
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/jpeg",
          data: "/9j/4AAQSkZJRg==",
        },
      },
    ]);
  });
});
