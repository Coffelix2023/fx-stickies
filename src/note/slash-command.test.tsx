import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { fireEvent } from "@testing-library/react";
import type { Editor } from "@tiptap/react";
import type { NoteContent } from "./document";
import { NoteBody, useNoteEditor } from "./editor";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./image-paste", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./image-paste")>()),
  encodeClipboardImage: () => Promise.resolve("data:image/png;base64,AAAA"),
}));

/**
 * jsdom 没有布局：suggestion 的 Floating UI 定位要 ResizeObserver，
 * 粘贴后编辑器滚到光标要 Range.getClientRects。两个都补上空实现。
 */
beforeAll(() => {
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;

  const emptyRects = () => [] as unknown as DOMRectList;
  Range.prototype.getClientRects ??= emptyRects;
  Range.prototype.getBoundingClientRect ??= () => new DOMRect();
});

afterEach(cleanup);

const empty = (): NoteContent => ({ type: "doc", content: [{ type: "paragraph" }] });

function Harness({
  content,
  expose,
}: {
  content: NoteContent;
  expose: (editor: Editor | null) => void;
}) {
  const editor = useNoteEditor(content, () => {}, "p1");
  expose(editor);
  return <NoteBody editor={editor} frozenRows={0} />;
}

async function mount(content: NoteContent = empty()) {
  const ref: { current: Editor | null } = { current: null };
  render(<Harness content={content} expose={(value) => (ref.current = value)} />);
  await waitFor(() => expect(ref.current).not.toBeNull());
  const editor = ref.current as Editor;
  editor.commands.focus("end");
  return editor;
}

/** 走真实打字路径：suggestion 靠事务里的文档变化判断，直接改 JSON 测不出来。 */
function type(editor: Editor, text: string) {
  for (const char of text) {
    const { from, to } = editor.state.selection;
    const insert = () => editor.state.tr.insertText(char, from, to);
    const handled = editor.view.someProp("handleTextInput", (handler) =>
      handler(editor.view, from, to, char, insert),
    );
    if (!handled) editor.view.dispatch(insert());
  }
}

/** 一次粘贴：整段文本在同一步里插进来。 */
function paste(editor: Editor, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: { getData: () => text },
  });
  editor.view.dom.dispatchEvent(event);
}

const menu = () => screen.queryByRole("listbox", { name: "插入命令" });
const options = () => screen.queryAllByRole("option").map((el) => el.textContent);

describe("斜杠命令", () => {
  it("敲 / 弹出候选，只列块级命令", async () => {
    const editor = await mount();

    type(editor, "/");

    await waitFor(() => expect(menu()).not.toBeNull());
    expect(options()).toEqual([
      "一级标题",
      "二级标题",
      "三级标题",
      "无序列表",
      "有序列表",
      "引用",
      "代码块",
      "分割线",
    ]);
  });

  it("继续输入按名称过滤", async () => {
    const editor = await mount();
    type(editor, "/");
    await waitFor(() => expect(menu()).not.toBeNull());

    type(editor, "代码");

    await waitFor(() => expect(options()).toEqual(["代码块"]));
  });

  it("回车执行，斜杠和查询词一起消失", async () => {
    const editor = await mount();
    type(editor, "/代码");
    await waitFor(() => expect(options()).toEqual(["代码块"]));

    fireEvent.keyDown(editor.view.dom, { key: "Enter" });

    await waitFor(() => expect(menu()).toBeNull());
    const doc = editor.getJSON().content ?? [];
    expect(doc[0]?.type).toBe("codeBlock");
    // `/代码` 只是命令入口，不该留在正文里（空代码块本身还会带一个换行）
    expect(editor.getText().includes("/")).toBe(false);
  });

  it("上下键换选中项，回车跑的是那一项", async () => {
    const editor = await mount();
    type(editor, "/");
    await waitFor(() => expect(menu()).not.toBeNull());

    fireEvent.keyDown(editor.view.dom, { key: "ArrowDown" });
    fireEvent.keyDown(editor.view.dom, { key: "Enter" });

    await waitFor(() => expect(menu()).toBeNull());
    const first = editor.getJSON().content?.[0];
    expect(first?.type).toBe("heading");
    expect(first?.attrs?.level).toBe(2);
  });

  it("Escape 关掉菜单，斜杠留在正文里", async () => {
    const editor = await mount();
    type(editor, "/引");
    await waitFor(() => expect(menu()).not.toBeNull());

    fireEvent.keyDown(editor.view.dom, { key: "Escape" });

    await waitFor(() => expect(menu()).toBeNull());
    expect(editor.getText()).toBe("/引");
  });

  it("没有匹配项时给空状态，不执行任何命令", async () => {
    const editor = await mount();
    type(editor, "/xyz");

    await waitFor(() => expect(menu()).not.toBeNull());
    expect(screen.getByText("没有匹配的命令")).toBeTruthy();

    // 回车照常分段，但没有任何命令被执行
    fireEvent.keyDown(editor.view.dom, { key: "Enter" });
    expect(editor.getJSON().content?.[0]).toMatchObject({
      type: "paragraph",
      content: [{ type: "text", text: "/xyz" }],
    });
  });

  it("代码块里敲 / 不弹菜单", async () => {
    const editor = await mount({
      type: "doc",
      content: [{ type: "codeBlock", content: [{ type: "text", text: "const a = 1;" }] }],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    type(editor, "/");

    expect(menu()).toBeNull();
  });

  it("行内代码里敲 / 不弹菜单", async () => {
    const editor = await mount({
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", marks: [{ type: "code" }], text: "a" }],
        },
      ],
    });
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);

    type(editor, "/");

    expect(menu()).toBeNull();
  });

  it("粘贴进来的 / 不弹菜单", async () => {
    const editor = await mount();

    paste(editor, "/代码");

    await waitFor(() => expect(editor.getText()).toBe("/代码"));
    expect(menu()).toBeNull();
  });

  it("粘贴之后接着打字也不弹，把那段删掉重敲 / 才弹", async () => {
    const editor = await mount();
    paste(editor, "/代码");
    await waitFor(() => expect(editor.getText()).toBe("/代码"));

    // 接着打字：粘贴进来的那段还在，仍然不算用户敲的触发符
    type(editor, "块");
    expect(menu()).toBeNull();

    // 删掉整段后重新敲，才重新当触发符
    editor.commands.setTextSelection({ from: 1, to: editor.state.doc.content.size - 1 });
    type(editor, "/");
    await waitFor(() => expect(menu()).not.toBeNull());
  });

  it("中文句读之后能触发，英文与网址里不能", async () => {
    const editor = await mount({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "你好。" }] }],
    });
    type(editor, "/");
    await waitFor(() => expect(menu()).not.toBeNull());
    fireEvent.keyDown(editor.view.dom, { key: "Escape" });
    await waitFor(() => expect(menu()).toBeNull());

    // 句子没结束时接的 `/` 不算命令入口：abc/、http:// 都不该弹
    editor.commands.setContent({
      type: "doc",
      content: [{ type: "paragraph", content: [{ type: "text", text: "http:" }] }],
    });
    editor.commands.focus("end");
    type(editor, "/");
    expect(menu()).toBeNull();
  });
});
