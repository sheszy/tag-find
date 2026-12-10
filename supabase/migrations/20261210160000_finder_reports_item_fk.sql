do $$
declare
  item_attnum smallint;
  tag_items_oid oid;
  has_tag_items_fk boolean := false;
  has_orphan_reports boolean;
  foreign_key record;
begin
  tag_items_oid := to_regclass('public.tag_items');
  if tag_items_oid is null then
    raise exception 'public.tag_items must exist before repairing finder_reports.item_id';
  end if;

  select attnum into item_attnum
    from pg_attribute
    where attrelid = 'public.finder_reports'::regclass
      and attname = 'item_id'
      and not attisdropped;

  if item_attnum is null then
    raise exception 'public.finder_reports.item_id is missing';
  end if;

  for foreign_key in
    select conname, confrelid
      from pg_constraint
      where conrelid = 'public.finder_reports'::regclass
        and contype = 'f'
        and conkey = array[item_attnum]
  loop
    if foreign_key.confrelid = tag_items_oid then
      has_tag_items_fk := true;
    else
      execute format('alter table public.finder_reports drop constraint %I', foreign_key.conname);
    end if;
  end loop;

  if not has_tag_items_fk then
    select exists (
      select 1
        from public.finder_reports as report
        left join public.tag_items as item on item.id = report.item_id
        where item.id is null
    ) into has_orphan_reports;

    if has_orphan_reports then
      alter table public.finder_reports
        add constraint finder_reports_item_id_tag_items_fkey
        foreign key (item_id) references public.tag_items(id)
        on delete cascade not valid;
      raise notice 'Existing reports without a tag_items row were preserved; the new foreign key validates new reports.';
    else
      alter table public.finder_reports
        add constraint finder_reports_item_id_tag_items_fkey
        foreign key (item_id) references public.tag_items(id)
        on delete cascade;
    end if;
  end if;
end;
$$;
