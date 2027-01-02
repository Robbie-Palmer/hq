insert into "ingredient" ("slug", "name", "category", "created_at", "updated_at")
values
  ('black-beans', 'black beans', 'legume', now(), now()),
  ('celery-sticks', 'celery sticks', 'vegetable', now(), now()),
  ('wheaten-bread', 'wheaten bread', 'grain', now(), now())
on conflict ("slug") do update
set "name" = excluded."name", "category" = excluded."category", "updated_at" = now();
--> statement-breakpoint
insert into "ingredient_group_member" ("group_key", "ingredient_slug", "created_at")
values
  ('gluten', 'wheaten-bread', now()),
  ('legumes', 'black-beans', now()),
  ('wheat', 'wheaten-bread', now())
on conflict do nothing;
