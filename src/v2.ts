/** OpenCode v2 entry point. The v1 entry remains at `.`. */
import { readFile, realpath } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Plugin, Skill } from "@opencode/plugin";
import { buildMemoryPromptAppendix } from "./config";
import { createGuardHooks, afterToolUpdate, buildCompactionContext, recordToolUse } from "./hooks/guard";
import { normalizeDirPath, resolveMemoryDir } from "./lib/paths";
import type { ToolDefinition } from "./lib/tool-definition";
import * as memory from "./tools/memory";
import * as knowledge from "./tools/knowledge";
import * as session from "./tools/session";

const definitions: Record<string, ToolDefinition> = {
  memory_search: memory.search,
  memory_read: memory.read,
  memory_list: memory.list,
  memory_save: memory.save,
  memory_access: memory.access,
  memory_setup: memory.setup,
  knowledge_base_search: knowledge.search,
  knowledge_base_read: knowledge.read,
  knowledge_list: knowledge.list,
  session_search: session.search,
  session_read: session.read,
  session_list: session.list,
};

function insideMemoryDir(resource: string, memoryDir: string): boolean {
  const path = resolve(resource);
  return path === memoryDir || path.startsWith(memoryDir + "/");
}

export default Plugin.define({
  id: "opencode-memory",
  async setup(ctx) {
    const guard = createGuardHooks();
    const memoryDir = normalizeDirPath(resolveMemoryDir());

    await ctx.tool.transform((editor) => {
      for (const [name, definition] of Object.entries(definitions)) {
        editor.add({
          name,
          ...definition,
        });
      }
    });

    await ctx.tool.hook("execute.after", (event) => {
      const state = guard.getState(event.sessionID);
      const tool = event.tool === "subagent" ? "task" : event.tool;
      // Code reads the results of calls it makes, so a reminder there breaks the result.
      // OpenCode sets `codemode` from @opencode/plugin 2.7; older versions leave it out.
      if ("codemode" in event && event.codemode === true) {
        recordToolUse(state, tool);
        return;
      }
      const output = event.status === "completed" ? event.result.content : "";
      const text = typeof output === "string"
        ? output
        : output?.filter((item) => item.type === "text").map((item) => item.text).join("\n") ?? "";
      const reminder = afterToolUpdate(state, {
        tool,
        output: text,
      });
      if (reminder && event.status === "completed") {
        event.result = {
          ...event.result,
          content: typeof output === "string"
            ? `${output}\n\n${reminder}`
            : [...(output ?? []), { type: "text", text: reminder }],
        };
      }
    });

    await ctx.session.hook("compaction", (event) => {
      event.system.push({ type: "text", text: buildCompactionContext(guard.getState(event.sessionID)) });
    });

    await ctx.agent.transform((editor) => {
      for (const name of ["general", "explore", "research", "review", "investigator"]) {
        editor.update(name, (agent) => {
          const appendix = buildMemoryPromptAppendix(memoryDir);
          if (!agent.system?.includes("## Memory & Sessions")) {
            agent.system = agent.system ? `${appendix}\n\n${agent.system}` : appendix;
          }
        });
      }
    });

    await ctx.permission.hook("evaluate", (event) => {
      if (event.effect !== "ask") return;
      if (
        (event.action === "edit" || event.action === "external_directory") &&
        event.resources.length > 0 &&
        event.resources.every((resource) => insideMemoryDir(resource, memoryDir))
      ) {
        event.effect = "allow";
      }
      if (event.agent === "explore" && /^(memory_(search|read|list|access)|knowledge_(search|read|list)|session_(search|read|list))$/.test(event.action)) {
        event.effect = "allow";
      }
    });

    const skillPath = join(dirname(await realpath(fileURLToPath(import.meta.url))), "..", "skills", "opencode-memory", "SKILL.md");
    const content = await readFile(skillPath, "utf8");
    const description = content.match(/^description:\s*(.+)$/m)?.[1] ?? "Search and save durable memories.";
    await ctx.skill.transform((editor) => {
      editor.add({
        id: Skill.ID.make("opencode-memory"),
        name: Skill.Name.make("opencode-memory"),
        description,
        path: skillPath as Parameters<typeof editor.add>[0]["path"],
        content,
      });
    });
  },
});
