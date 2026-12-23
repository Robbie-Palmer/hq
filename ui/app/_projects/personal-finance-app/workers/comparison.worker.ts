import {
  type Comparison,
  execute,
  type Input,
  type Reply,
} from "../domain/comparisonTasks";

function send(message: Reply<Comparison>) {
  self.postMessage(message);
}

self.onmessage = async ({
  data,
}: MessageEvent<{ key: Comparison; input: Input<Comparison> }>) => {
  try {
    const value = await execute(
      data.key,
      data.input,
      new AbortController().signal,
      (done, total) => send({ kind: "progress", done, total }),
    );
    send({ kind: "result", value });
  } catch (error) {
    send({
      kind: "error",
      message: error instanceof Error ? error.message : "Comparison failed.",
    });
  }
};

send({ kind: "ready" });
