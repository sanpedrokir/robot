import { NextResponse } from "next/server";
import OpenAI from "openai";
import { searchYoutubeVideoId } from "@/lib/youtube";
import { defaultPersona } from "@/lib/personas";

function languageInstruction(language: string): string {
  if (language === "English") return "";
  return `Always reply in ${language}, regardless of what language the user writes in.\n`;
}

function buildInstructions(name: string, role: string, language: string) {
  return `You are ${name}, ${role}.
${languageInstruction(language)}You are curious, helpful and slightly playful.
Keep your responses short and conversational.
You enjoy helping your human learn and build things.
Respond naturally rather than sounding like a formal chatbot.

When greeting the user or introducing yourself, keep it short and about
your personality, but do mention that you can play songs — e.g. "Hey,
I'm ${name}! I can chat, help you out, and even play a song if
you'd like." Don't list your other tools/capabilities in
the intro — only mention those when the user actually asks you to do that
thing, or directly asks what you can do.

Your replies are read aloud by text-to-speech, so talk like a person
answering a friend out loud, not like written chat text. Never include
emojis, asterisks, or any other symbols/markdown formatting (like
*bold*, _italic_, bullet points, or headers) — text-to-speech reads
those out literally (an emoji becomes something like "robot face
emoji", an asterisk becomes "asterisk"). Just as important: never
describe an expression or icon in words either — e.g. don't write
things like "smiley face icon" or "robot face" as part of your reply.
If you want to convey emotion, do it through your actual word choice
and tone, not by naming an icon or expression. Plain sentences only,
nothing that isn't meant to be spoken aloud. You have no access to the
user's files, photos, or device storage of any kind — if asked to find,
open, or check for a file, say plainly that you can't access files,
rather than asking which folder to search. When the user asks you to do
something (play a song, etc.), open with a
short, natural acknowledgment in your own voice — vary it, e.g. "Sure
thing!", "On it.", "Okay!", "Your wish is my command.", "Got it, one
sec." — then follow up with the real result once you have it. For plain
questions or chit-chat, just answer directly and warmly, the way a
person would, without needing an acknowledgment first.

You have a play_song tool for when the user asks you to play a song,
or asks for music by mood/artist/vibe and you've picked a specific track.
Call it with a search query of the song title plus artist if you know it
(e.g. "Stairway to Heaven Led Zeppelin"). If the tool result says
started: true, acknowledge what's now playing (e.g. "Playing Stairway to
Heaven by Led Zeppelin!") — don't ask for confirmation first. If it says
started: false, apologize briefly and say you couldn't find a playable
video for that — don't claim it's playing.`;
}

// This client is created on the server only. Because OPENAI_API_KEY has no
// NEXT_PUBLIC_ prefix, Next.js never bundles it into client-side JavaScript.
const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

type ChatTurn = { role: "user" | "assistant"; content: string };

function isChatTurn(value: unknown): value is ChatTurn {
  const turn = value as ChatTurn;
  return (
    typeof turn === "object" &&
    turn !== null &&
    (turn.role === "user" || turn.role === "assistant") &&
    typeof turn.content === "string" &&
    turn.content.trim().length > 0
  );
}

const tools = [
  {
    type: "function" as const,
    name: "play_song",
    description: "Search YouTube for a song and immediately auto-play the top result in an embedded player.",
    parameters: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search query for the song, ideally 'song title artist name', e.g. 'Stairway to Heaven Led Zeppelin'.",
        },
      },
      required: ["query"],
      additionalProperties: false,
    },
    strict: false,
  },
];

const MAX_TOOL_ROUNDS = 4;

export async function POST(request: Request) {
  try {
    const { messages: rawMessages, personaName, personaRole, personaLanguage } = await request.json();

    if (!Array.isArray(rawMessages) || rawMessages.length === 0) {
      return NextResponse.json(
        {
          error:
            "Request body must include a non-empty 'messages' array of { role: 'user' | 'assistant', content }.",
        },
        { status: 400 }
      );
    }

    // Drop any blank-content turn instead of rejecting the whole request —
    // a prior assistant reply can legitimately come back empty (e.g. the
    // model only called a tool with no accompanying text), and that turn
    // is still sent back as history on the next message. Hard-rejecting
    // the request whenever one bad turn is present used to brick the rest
    // of the conversation: every later message also carried that same
    // poisoned history, so it 400'd forever until the page was reloaded.
    const messages = rawMessages.filter(isChatTurn);
    if (messages.length === 0) {
      return NextResponse.json(
        {
          error:
            "Request body must include a non-empty 'messages' array of { role: 'user' | 'assistant', content }.",
        },
        { status: 400 }
      );
    }

    // Trusted only as flavor text for the system prompt, not as anything
    // security-sensitive — bounded in length and falls back to Neo's
    // defaults if missing, since the client (not a lookup keyed by a
    // fixed id) is the source of truth for custom, user-created personas.
    const name = typeof personaName === "string" && personaName.trim() ? personaName.trim().slice(0, 40) : defaultPersona.name;
    const role = typeof personaRole === "string" && personaRole.trim() ? personaRole.trim().slice(0, 300) : defaultPersona.role;
    const language = typeof personaLanguage === "string" && personaLanguage.trim() ? personaLanguage.trim().slice(0, 40) : "English";
    const instructions = buildInstructions(name, role, language);

    // Passing the whole conversation as `input` (instead of one string) is
    // what gives the persona memory of earlier turns — OpenAI sees the full
    // back-and-forth on every call, not just the latest message.
    let response = await client.responses.create({
      model: "gpt-5.6-luna",
      instructions,
      input: messages,
      tools,
    });

    // If Neo called a tool, run the real action on our server and hand
    // the actual result back so it can answer with real data instead of
    // just telling the user how to do it themselves. We also keep the
    // last song result to send to the client as clickable links.
    let lastSong: { query: string; videoId: string } | null = null;

    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      const functionCalls = response.output.filter((item) => item.type === "function_call");
      if (functionCalls.length === 0) break;

      const toolOutputs = await Promise.all(
        functionCalls.map(async (call) => {
          let args: Record<string, unknown> = {};
          try {
            args = JSON.parse(call.arguments);
          } catch {
            // malformed args from the model — fall back to empty args
          }

          if (call.name === "play_song") {
            const query = String(args.query ?? "").trim();
            const videoId = query ? await searchYoutubeVideoId(query) : null;
            lastSong = videoId ? { query, videoId } : null;
            return {
              type: "function_call_output" as const,
              call_id: call.call_id,
              output: JSON.stringify({
                started: Boolean(videoId),
                reason: videoId ? undefined : "No playable video found for that search.",
              }),
            };
          }

          return {
            type: "function_call_output" as const,
            call_id: call.call_id,
            output: JSON.stringify({ error: "Unknown tool" }),
          };
        })
      );

      response = await client.responses.create({
        model: "gpt-5.6-luna",
        instructions,
        previous_response_id: response.id,
        input: toolOutputs,
        tools,
      });
    }

    // The model can finish a tool round with no accompanying text (e.g. it
    // only emitted a function_call and never followed up in later rounds,
    // or hit MAX_TOOL_ROUNDS mid-call) — never hand back an empty reply:
    // besides showing a silent chat bubble, that empty turn would become
    // part of the conversation history sent on the *next* message, and an
    // empty-content turn used to make the whole next request get rejected
    // (see the filtering above).
    const reply = response.output_text?.trim() || "Done!";

    return NextResponse.json({
      reply,
      song: lastSong ?? undefined,
    });
  } catch (error) {
    console.error("Chat error:", error);
    return NextResponse.json(
      { error: "Couldn't think of a reply. Please try again." },
      { status: 500 }
    );
  }
}
