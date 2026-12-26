import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import * as PhoneNotifications from "./PhoneNotifications.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "phone",
  Effect.fnUntraced(function* (handlers) {
    const phoneNotifications = yield* PhoneNotifications.PhoneNotifications;
    return handlers.handle(
      "notify",
      Effect.fn("environment.phone.notify")(function* (args) {
        yield* annotateEnvironmentRequest(args.endpoint.name);
        yield* requireEnvironmentScope(AuthOrchestrationOperateScope);
        return yield* phoneNotifications.notify(args.payload);
      }),
    );
  }),
);
