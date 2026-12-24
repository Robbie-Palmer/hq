import { Card } from "@hq/ui/card";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@hq/ui/tooltip";
import Image from "next/image";
import Link from "next/link";
import { getTechIconUrl } from "@/lib/api/tech-icons";
import type { TechnologyBadgeView } from "@/lib/domain/technology/technologyViews";

interface TechnologyCardProps {
  technology: TechnologyBadgeView;
  description?: string;
}

export function TechnologyCard({
  technology,
  description,
}: Readonly<TechnologyCardProps>) {
  const iconUrl = getTechIconUrl(technology.name, technology.iconSlug);

  const cardContent = (
    <Card
      id={`tech-${technology.slug}`}
      className="transition-all hover:shadow-lg hover:border-primary/50 h-full group aspect-square flex items-center justify-center p-3 scroll-mt-24 relative"
    >
      <div className="flex flex-col items-center justify-center gap-2 w-full">
        {iconUrl && (
          <div className="shrink-0 w-10 h-10 flex items-center justify-center relative">
            <Image
              src={iconUrl}
              alt={technology.name}
              width={40}
              height={40}
              className="block object-contain brightness-0 dark:invert"
            />
          </div>
        )}
        <div className="text-center text-sm font-medium line-clamp-2 w-full px-1">
          {technology.name}
        </div>
      </div>
    </Card>
  );

  const wrappedCard = (
    <Link href={`/technologies/${technology.slug}`}>{cardContent}</Link>
  );

  if (description) {
    return (
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>{wrappedCard}</TooltipTrigger>
          <TooltipContent className="max-w-[200px]">
            <p className="text-sm leading-relaxed text-center">{description}</p>
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>
    );
  }

  return wrappedCard;
}
