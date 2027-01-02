# 共有マップの権限の変更（v2.14.2）

**実施済み（2027-01-02）**：手順1 → v2.14.2 の公開 → 手順2 の順に実行し、
ログインしていない状態で直接読めるマップが0件になったことを確認した。

## 何が問題だったか

`maps_select_shared` と `maps_update_collab` の条件は「共有中（共同編集中）であること」だけで、
共有リンクの番号を知っているかを確かめていなかった。そのため、リンクを知らない人でもデータベースへ
直接問い合わせると、共有中のマップを一覧で読め、共同編集中のマップは中身を書き換えられた。

## 直し方

番号を渡した人にだけ、そのマップ1件を返す関数（窓口）を通すようにし、表への直接の権限は外す。
**順番を守ること**（先に手順2を行うと、共有リンクが開けなくなる）。

1. 手順1を実行する（窓口を足すだけ。今の動きは変わらない）
2. 窓口を使う版のアプリ（v2.14.2 以降）を公開する
3. 手順2を実行する（古い条件を外す。ここで問題がふさがる）

## 手順1: 窓口を足す

```sql
-- 手順1
begin;

-- 共有リンクの番号が合うマップを1件だけ返す
create or replace function public.get_shared_map(p_share_id text)
returns table (name text, data jsonb, is_public boolean, allow_collab boolean)
language sql stable security definer
set search_path = public, pg_temp
as $$
  select m.name, m.data, m.is_public, m.allow_collab
  from public.maps m
  where m.share_id = p_share_id and m.is_public = true;
$$;

-- 共同編集中のマップの中身だけを保存する。保存できたら true
create or replace function public.save_shared_map(p_share_id text, p_data jsonb)
returns boolean
language plpgsql security definer
set search_path = public, pg_temp
as $$
begin
  if p_data is null or jsonb_typeof(p_data -> 'root') is distinct from 'object' then
    return false;
  end if;
  update public.maps m set data = p_data
  where m.share_id = p_share_id and m.is_public = true and m.allow_collab = true;
  return found;
end;
$$;

revoke all on function public.get_shared_map(text) from public;
revoke all on function public.save_shared_map(text, jsonb) from public;
grant execute on function public.get_shared_map(text) to anon, authenticated;
grant execute on function public.save_shared_map(text, jsonb) to anon, authenticated;

notify pgrst, 'reload schema';
commit;

select '手順1 完了' as 結果, count(*) as 窓口の数
from pg_proc
where pronamespace = 'public'::regnamespace and proname in ('get_shared_map', 'save_shared_map');
```

「手順1 完了」「2」と出れば成功。

## 手順2: 古い条件を外す（アプリの公開後）

```sql
-- 手順2
begin;

do $$
begin
  if to_regprocedure('public.get_shared_map(text)') is null
     or to_regprocedure('public.save_shared_map(text, jsonb)') is null then
    raise exception '先に手順1を実行してください（何も変更していません）';
  end if;
end;
$$;

drop policy if exists maps_select_shared on public.maps;
drop policy if exists maps_update_collab on public.maps;

commit;

select policyname as 残っているルール, cmd as 操作, qual as 条件
from pg_policies where schemaname = 'public' and tablename = 'maps'
order by policyname;
```

`maps_delete_own`・`maps_insert_own`・`maps_select_own`・`maps_update_own` の4行だけになれば成功。

## 元に戻すとき（共有リンクが開けなくなった場合の応急処置）

問題のある状態に戻るので、原因を直したら手順2をもう一度実行する。

```sql
-- 元に戻す
create policy maps_select_shared on public.maps for select
  using (is_public = true and share_id is not null);
create policy maps_update_collab on public.maps for update
  using (is_public = true and allow_collab = true and share_id is not null)
  with check (is_public = true and allow_collab = true and share_id is not null);
```
