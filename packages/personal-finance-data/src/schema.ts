import * as decisionSchema from "./decision-schema";
import * as projectSchema from "./project-schema";
import * as planningSchema from "./planning-schema";
import * as runtimeSchema from "./runtime-schema";
import * as scenarioSchema from "./scenario-schema";

export * from "./project-schema";
export * from "./decision-schema";
export * from "./planning-schema";
export * from "./runtime-schema";
export * from "./scenario-schema";

export const schema = { ...runtimeSchema, ...projectSchema, ...planningSchema, ...decisionSchema, ...scenarioSchema };
