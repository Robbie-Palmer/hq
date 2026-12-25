import { Badge } from "@hq/ui/badge";
import { cn } from "@hq/ui/styles";
import {
  INITIATIVE_STATUS_CONFIG,
  type InitiativeStatus,
} from "@/lib/domain/initiative/initiative";

interface InitiativeStatusBadgeProps {
  status: InitiativeStatus;
  className?: string;
}

export function InitiativeStatusBadge({
  status,
  className,
}: Readonly<InitiativeStatusBadgeProps>) {
  return (
    <Badge
      className={cn(INITIATIVE_STATUS_CONFIG[status].badgeClass, className)}
    >
      {INITIATIVE_STATUS_CONFIG[status].label}
    </Badge>
  );
}
