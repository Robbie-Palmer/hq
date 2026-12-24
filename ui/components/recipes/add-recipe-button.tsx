"use client";

import { Button } from "@hq/ui/button";
import { Plus } from "lucide-react";
import Link from "next/link";
import { authClient } from "@/lib/auth-client";

export function AddRecipeButton() {
  const { data: session, isPending } = authClient.useSession();
  if (isPending || !session) return null;

  return (
    <Button
      asChild
      className="rounded-full border border-[var(--terracotta-deep)] bg-[var(--terracotta)] text-white hover:bg-[var(--terracotta-deep)]"
    >
      <Link href="/recipes/add">
        <Plus /> Add recipe
      </Link>
    </Button>
  );
}
