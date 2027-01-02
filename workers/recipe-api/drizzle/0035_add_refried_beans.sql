insert into "ingredient" ("slug", "name", "category", "created_at", "updated_at")
values ('refried-beans', 'refried beans', 'legume', now(), now())
on conflict ("slug") do update
set "name" = excluded."name", "category" = excluded."category", "updated_at" = now();
--> statement-breakpoint
insert into "ingredient_group_member" ("group_key", "ingredient_slug", "created_at")
values ('legumes', 'refried-beans', now())
on conflict do nothing;
