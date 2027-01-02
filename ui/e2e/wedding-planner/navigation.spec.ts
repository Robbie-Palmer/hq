import { test } from "@playwright/test";
import {
  checkWeddingHistory,
  checkWeddingKeyboardNavigation,
} from "./navigation";

test("keeps wedding workflows addressable through refresh and history", async ({
  page,
}) => {
  await checkWeddingHistory(page);
});

test("keeps primary navigation keyboard-usable on a narrow screen", async ({
  page,
}) => {
  await checkWeddingKeyboardNavigation(page);
});
