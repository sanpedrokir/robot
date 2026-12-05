export type RobotState = "idle" | "listening" | "thinking" | "speaking" | "happy";

export type ChatMessage = {
  id: number;
  sender: "user" | "milo";
  text: string;
};
