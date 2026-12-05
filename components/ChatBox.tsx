import { useEffect, useRef } from "react";
import type { ChatMessage } from "@/lib/types";

export default function ChatBox({ messages }: { messages: ChatMessage[] }) {
  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages]);

  return (
    <div className="flex w-full max-w-md flex-col items-center gap-1">
      <div className="h-64 w-full overflow-y-auto rounded-2xl border-2 border-slate-200 bg-white p-4 flex flex-col gap-2">
        {messages.length === 0 && (
          <p className="text-sm text-slate-400 text-center m-auto">
            Say Hello!
          </p>
        )}

        {messages.map((message) => (
          <div
            key={message.id}
            className={`max-w-[75%] px-3 py-2 rounded-2xl text-sm ${
              message.sender === "user"
                ? "self-end bg-sky-500 text-white"
                : "self-start bg-slate-100 text-slate-800"
            }`}
          >
            {message.text}
          </div>
        ))}

        <div ref={bottomRef} />
      </div>

      <p className="text-[11px] text-slate-400">
        Chats aren&apos;t saved — they reset when you reload.{" "}
        <a href="/privacy" className="underline hover:text-slate-600">
          Privacy policy
        </a>
      </p>
    </div>
  );
}
