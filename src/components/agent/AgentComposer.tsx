import { useEffect } from "react";
import { EditorContent, useEditor, type Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";

// The composer is a plain-text document. Do not share marks, pasted HTML,
// shortcuts or undo history with the resume editor.
const extensions = [StarterKit.configure({
  blockquote: false, bold: false, bulletList: false, code: false, codeBlock: false,
  heading: false, horizontalRule: false, italic: false, link: false, listItem: false,
  listKeymap: false, orderedList: false, strike: false, underline: false,
  hardBreak: false, trailingNode: false,
})];

const documentFor = (value: string) => ({
  type: "doc",
  content: value.split("\n").map(text => ({
    type: "paragraph",
    content: text ? [{ type: "text", text }] : [],
  })),
});

function textOf(editor: Editor) {
  const lines: string[] = [];
  editor.state.doc.forEach(node => lines.push(node.textContent));
  return lines.join("\n");
}

interface ComposerProps {
  zh: boolean;
  value: string;
  onChange: (value: string) => void;
  canSend: boolean;
  onSend: () => void;
}

export function AgentComposer({ zh, value, onChange, canSend, onSend }: ComposerProps) {
  const editor = useEditor({
    extensions,
    content: documentFor(value),
    immediatelyRender: false,
    shouldRerenderOnTransaction: false,
    onUpdate: ({ editor }) => onChange(textOf(editor)),
    editorProps: {
      attributes: {
        role: "textbox",
        "aria-label": zh ? "发送给 Agent" : "Message Agent",
        "aria-multiline": "true",
        "data-agent-composer": "true",
        class: "min-h-16 max-h-40 overflow-y-auto outline-none [overflow-wrap:anywhere] [&_p]:m-0",
      },
    },
  });

  useEffect(() => {
    if (!editor || editor.isDestroyed || textOf(editor) === value) return;
    editor.commands.setContent(documentFor(value), { emitUpdate: false });
    if (value) editor.commands.focus("end");
  }, [editor, value]);

  return (
    <div
      className="relative px-1 pb-2 pt-1 text-sm leading-6"
      onPasteCapture={event => {
        event.preventDefault();
        event.stopPropagation();
        const text = event.clipboardData.getData("text/plain").replace(/\r\n?/g, "\n");
        if (text) editor?.commands.insertContent(
          text.includes("\n") ? documentFor(text).content : { type: "text", text }
        );
      }}
      onDropCapture={event => {
        event.preventDefault();
        event.stopPropagation();
      }}
      onKeyDownCapture={event => {
        if (!editor || event.key !== "Enter" || event.nativeEvent.isComposing ||
            event.keyCode === 229 || editor.view.composing) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.shiftKey) editor.commands.splitBlock();
        else if (canSend) onSend();
      }}
    >
      {!value && (
        <span className="pointer-events-none absolute text-muted-foreground">
          {zh ? "想讨论什么，或修改哪一段？" : "Ask a question or request an edit…"}
        </span>
      )}
      <EditorContent editor={editor} />
    </div>
  );
}
