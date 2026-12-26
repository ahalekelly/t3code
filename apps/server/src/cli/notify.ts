import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { PhoneNotification } from "@t3tools/contracts/phoneNotifications";
import * as Console from "effect/Console";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { projectLocationFlags, resolveCliAuthConfig } from "./config.ts";
import * as RunningServer from "./runningServer.ts";

const decodeNotification = Schema.decodeEffect(PhoneNotification);
const REQUEST_TIMEOUT = "60 seconds";

export class NotifyServerNotRunningError extends Schema.TaggedError<NotifyServerNotRunningError>()(
  "NotifyServerNotRunningError",
  {},
) {
  override get message(): string {
    return "T3 Code is not running here, so the notification was not sent.";
  }
}

export const notifyCommand = Command.make("notify", {
  ...projectLocationFlags,
  message: Argument.String("message").pipe(Argument.withDescription("The notification's text.")),
  title: Flag.String("title").pipe(
    Flag.withDescription("The notification's title."),
    Flag.withDefault("T3 Code"),
  ),
  open: Flag.String("open").pipe(
    Flag.withDescription("What a tap opens: a web address, or /threads/<environment>/<thread>."),
  ),
}).pipe(
  Command.withDescription(
    "Send a notification to your phone. Prints `sent`, or `silenced` when you are using the desktop app.",
  ),
  Command.withHandler(
    Effect.fn("cli.notify")(function* (flags) {
      const logLevel = yield* GlobalFlag.LogLevel;
      const config = yield* resolveCliAuthConfig(flags, logLevel);
      const payload = yield* decodeNotification({
        title: flags.title,
        body: flags.message,
        link: flags.open,
      });
      yield* Effect.gen(function* () {
        const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath);
        if (Option.isNone(running)) return yield* new NotifyServerNotRunningError();
        const client = yield* RunningServer.serverClient(running.value.origin, [
          AuthOrchestrationOperateScope,
        ]);
        const { outcome } = yield* client.phone.notify({ headers: {}, payload });
        yield* Console.log(outcome);
      }).pipe(
        Effect.timeout(REQUEST_TIMEOUT),
        Effect.scoped,
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provideMerge(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, config.logLevel)),
          ),
        ),
      );
    }),
  ),
);
