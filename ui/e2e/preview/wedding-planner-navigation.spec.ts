import {
  checkWeddingHistory,
  checkWeddingKeyboardNavigation,
} from "../wedding-planner/navigation";
import { test } from "./preview-test-helpers";

test("keeps wedding workflows addressable through refresh and history", async ({
  createPreviewSession,
}) => {
  const { page } = await createPreviewSession();
  await checkWeddingHistory(page);
});

test("keeps primary navigation keyboard-usable on a narrow screen", async ({
  createPreviewSession,
}) => {
  const { page } = await createPreviewSession();
  await checkWeddingKeyboardNavigation(page);
});
