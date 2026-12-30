import { expect, test } from "bun:test";
import plugin from "../src/v2";
import { withMemoryDir } from "./helpers";

test("v2 entry registers tools, skill, prompt, permissions and guard hooks", async () => {
  await withMemoryDir(async (memoryDir) => {
    const tools = new Map<string, any>();
    const agents = new Map<string, any>([
      ["general", { system: "Existing instructions" }],
      ["explore", { system: "" }],
    ]);
    const skills: any[] = [];
    const hooks = new Map<string, (event: any) => void>();
    const context = {
      tool: {
        transform: async (callback: (editor: any) => void) => callback({ add: (item: any) => tools.set(item.name, item) }),
        hook: async (name: string, callback: (event: any) => void) => hooks.set(`tool.${name}`, callback),
      },
      session: { hook: async (name: string, callback: (event: any) => void) => hooks.set(`session.${name}`, callback) },
      agent: {
        transform: async (callback: (editor: any) => void) => callback({
          update: (name: string, update: (agent: any) => void) => {
            const agent = agents.get(name);
            if (agent) update(agent);
          },
        }),
      },
      permission: { hook: async (name: string, callback: (event: any) => void) => hooks.set(`permission.${name}`, callback) },
      skill: { transform: async (callback: (editor: any) => void) => callback({ add: (item: any) => skills.push(item) }) },
    };

    await plugin.setup(context as any);
    expect(tools.size).toBe(12);
    expect(tools.has("session_search_all")).toBe(false);
    expect(tools.get("session_search").description).toContain("OpenCode, Pi, and Codex");
    expect(tools.get("session_search").input.safeParse({ query: "retry", harness: "codex" }).success).toBe(true);
    expect(tools.get("session_search").input.safeParse({ query: "retry", harness: "unknown" }).success).toBe(false);
    expect(tools.get("knowledge_base_search").input.safeParse({ query: "test" }).success).toBe(true);
    expect(tools.has("knowledge_base_read")).toBe(true);
    expect(tools.has("knowledge_search")).toBe(false);
    expect(tools.has("knowledge_read")).toBe(false);
    expect(tools.get("memory_list").input.safeParse({}).success).toBe(true);
    const result = await tools.get("memory_list").execute({}, { sessionID: "test" });
    expect(result.content).toContain("Memory");
    expect(agents.get("general").system).toContain("## Memory & Sessions");
    expect(agents.get("general").system).toContain("Existing instructions");
    expect(skills[0].content).toContain("# OpenCode Memory");

    const permission = { effect: "ask", action: "edit", resources: [`${memoryDir}/technical/example.md`] };
    hooks.get("permission.evaluate")!(permission);
    expect(permission.effect).toBe("allow");
    const outside = { effect: "ask", action: "edit", resources: ["/tmp/elsewhere.md"] };
    hooks.get("permission.evaluate")!(outside);
    expect(outside.effect).toBe("ask");

    for (let i = 0; i < 11; i++) {
      const event = { tool: "read", sessionID: "test", status: "completed", result: { content: "file" } };
      hooks.get("tool.execute.after")!(event);
      if (i === 7) expect(event.result.content).toContain("memory_search");
    }
    const subagent = {
      tool: "subagent", sessionID: "test", status: "completed",
      result: { content: "## Discoveries worth saving\n- A reusable fact" },
    };
    hooks.get("tool.execute.after")!(subagent);
    expect(subagent.result.content).toContain("memory_save");

    // The live runtime normalizes tool results to blocks before calling hooks.
    // A reminder must append to those blocks, retaining errors and attachments.
    const content = [
      { type: "text", text: "Could not read ../outside.md: path is missing or outside the memory directory" },
      { type: "file", uri: "file:///tmp/example.txt", mime: "text/plain" },
    ];
    for (let i = 0; i < 8; i++) {
      const event = {
        tool: "read", sessionID: "blocks", status: "completed",
        result: { content, metadata: { retained: true }, output: { retained: true } },
      };
      hooks.get("tool.execute.after")!(event);
      expect(event.result.content.slice(0, 2)).toEqual(content);
      expect(event.result.metadata).toEqual({ retained: true });
      expect(event.result.output).toEqual({ retained: true });
      if (i === 7) {
        expect(event.result.content).toHaveLength(3);
        expect(event.result.content[2]).toEqual({ type: "text", text: expect.stringContaining("memory_search") });
      }
    }
    const blockSubagent = {
      tool: "subagent", sessionID: "blocks", status: "completed",
      result: { content: [{ type: "text", text: "## Discoveries worth saving\n- A reusable fact" }] },
    };
    hooks.get("tool.execute.after")!(blockSubagent);
    expect(blockSubagent.result.content[0].text).toContain("Discoveries worth saving");
    expect(blockSubagent.result.content.at(-1)?.text).toContain("memory_save");

    // Code reads the results of calls it makes: they get no reminder and don't count toward one.
    for (let i = 0; i < 10; i++) {
      const event = { tool: "read", sessionID: "code", codemode: true, status: "completed", result: { content: "{}" } };
      hooks.get("tool.execute.after")!(event);
      expect(event.result.content).toBe("{}");
    }
    // A search made from code still counts as a search.
    const search = { tool: "memory_search", sessionID: "code", codemode: true, status: "completed", result: { content: "" } };
    hooks.get("tool.execute.after")!(search);
    for (let i = 0; i < 8; i++) {
      const event = { tool: "read", sessionID: "code", status: "completed", result: { content: "file" } };
      hooks.get("tool.execute.after")!(event);
      if (i === 7) expect(event.result.content).toContain("without calling session_search.");
    }
    const compact = { sessionID: "test", system: [] as any[] };
    hooks.get("session.compaction")!(compact);
    expect(compact.system[0].text).toContain("MEMORY RETROSPECTIVE");
  });
});
