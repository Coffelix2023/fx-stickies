import { Extension, type Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import { ReactRenderer } from "@tiptap/react";
import Suggestion from "@tiptap/suggestion";
import type { LucideIcon } from "lucide-react";

/**
 * `/` 命令菜单。
 *
 * 触发、查询范围和键盘生命周期交给 `@tiptap/suggestion`（MIT，与现有 Tiptap 同版本），
 * 菜单本身用项目自己的 React 画，不引入付费 UI 组件。
 * 菜单项由工具栏那份定义过滤而来，执行逻辑不复制第二份。
 */

/** 菜单一项。工具栏的 `Item` 结构上就是它，所以直接传进来即可。 */
export type SlashItem = {
  label: string;
  icon: LucideIcon;
  run: (editor: Editor) => void;
};

const pluginKey = new PluginKey("slashMenu");

type MenuProps = {
  items: SlashItem[];
  active: number;
  onPick: (index: number) => void;
};

/** 候选列表。鼠标按下不抢焦点，编辑器选区因此保住，选完还能接着写。 */
function SlashMenu({ items, active, onPick }: MenuProps) {
  if (items.length === 0) {
    return (
      <div className="note-slash" role="listbox" aria-label="插入命令">
        <div className="note-slash-empty">没有匹配的命令</div>
      </div>
    );
  }
  return (
    <div className="note-slash" role="listbox" aria-label="插入命令">
      {items.map((item, index) => {
        const Icon = item.icon;
        return (
          <button
            key={item.label}
            type="button"
            role="option"
            aria-selected={index === active}
            className="note-slash-item"
            data-active={index === active}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onPick(index)}
          >
            <Icon aria-hidden />
            <span>{item.label}</span>
          </button>
        );
      })}
    </div>
  );
}

export const SlashCommands = Extension.create<{ items: () => SlashItem[] }>({
  name: "slashCommands",

  addOptions() {
    return { items: () => [] };
  },

  addProseMirrorPlugins() {
    const all = this.options.items;
    /** 上一次粘贴进来的那段 `/…` 文本；见 shouldShow。 */
    let pastedText: string | null = null;
    return [
      Suggestion<SlashItem, SlashItem>({
        editor: this.editor,
        pluginKey,
        char: "/",
        // 行首或一句话说完之后才弹：中文句子后面紧跟的是句读，光认空格等于在中文里点不出来。
        allowedPrefixes: [" ", "。", "，", "！", "？", "；", "：", "、"],
        // 菜单挂在便签根节点里，配色和字号跟着纸张走。
        container: ".note",
        floatingUi: { strategy: "fixed" },
        items: ({ query }) => all().filter((item) => item.label.includes(query)),

        // 代码里敲 `/` 是字面量：代码块和行内代码都不弹菜单。
        allow: ({ state, range }) => {
          if (state.doc.resolve(range.from).parent.type.name === "codeBlock") return false;
          const code = state.schema.marks.code;
          return !code || !state.doc.rangeHasMark(range.from, range.from + 1, code);
        },

        // 粘贴的 `/` 不该弹菜单。粘贴是一次插入整段文本，`/` 落在改写范围里；
        // 但一次粘贴之后光标处还会走若干不带步骤的事务，所以得记住这段文本，
        // 只要它仍原样留在光标前面就继续拦。删掉它就不再拦，重新敲 `/` 照常弹。
        shouldShow: ({ transaction, range, text }) => {
          const pasted = transaction.steps.some(
            (step) =>
              step instanceof ReplaceStep &&
              step.slice.size > 1 &&
              step.from <= range.from &&
              step.to >= range.from,
          );
          if (pasted) pastedText = text;
          else if (pastedText !== null) {
            if (text.startsWith(pastedText)) return false;
            pastedText = null;
          }
          return !pasted;
        },

        command: ({ editor, range, props }) => {
          // 先清掉 `/查询词`，让命令作用在这个空出来的块上。
          editor.chain().focus().deleteRange(range).run();
          props.run(editor);
        },

        render: () => {
          let component: ReactRenderer<unknown, MenuProps> | null = null;
          let unmount: (() => void) | null = null;
          let items: SlashItem[] = [];
          let active = 0;
          let run: ((item: SlashItem) => void) | null = null;

          const pick = (index: number) => {
            const item = items[index];
            if (item && run) run(item);
          };
          const paint = () => component?.updateProps({ items, active, onPick: pick });

          return {
            onStart: (props) => {
              run = props.command;
              items = props.items;
              active = 0;
              component = new ReactRenderer(SlashMenu, {
                editor: props.editor,
                props: { items, active, onPick: pick },
              });
              // 定位与滚动跟随由 suggestion 的 mount 负责，不自己挂监听。
              unmount = props.mount(component.element);
            },

            onUpdate: (props) => {
              run = props.command;
              items = props.items;
              active = 0;
              paint();
            },

            onKeyDown: ({ event }) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                if (items.length === 0) return true;
                const step = event.key === "ArrowDown" ? 1 : items.length - 1;
                active = (active + step) % items.length;
                paint();
                return true;
              }
              if (event.key === "Enter") {
                if (items.length === 0) return false;
                pick(active);
                return true;
              }
              // Escape 由 suggestion 自己收口：关菜单、保留正文。
              return false;
            },

            onExit: () => {
              unmount?.();
              component?.destroy();
              unmount = null;
              component = null;
            },
          };
        },
      }),
    ];
  },
});
