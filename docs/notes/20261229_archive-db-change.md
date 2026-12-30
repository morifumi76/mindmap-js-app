# アーカイブ機能のデータベース変更（v2.11.0）

アーカイブ機能を公開する**前に**、Supabase の SQL Editor で次を1回実行する。
既存のマップの中身は変わらない（全件が「アーカイブしていない」状態になる）。

```sql
-- アーカイブ済みかどうかの列を追加
ALTER TABLE public.maps
  ADD COLUMN IF NOT EXISTS archived BOOLEAN NOT NULL DEFAULT false;

-- 共同編集のゲストがアーカイブ状態を変えられないようにする
CREATE OR REPLACE FUNCTION public.maps_protect_archived()
RETURNS TRIGGER AS $$
BEGIN
  IF auth.uid() IS DISTINCT FROM OLD.user_id THEN
    NEW.archived = OLD.archived;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS maps_protect_archived ON public.maps;
CREATE TRIGGER maps_protect_archived
  BEFORE UPDATE ON public.maps
  FOR EACH ROW EXECUTE FUNCTION public.maps_protect_archived();
```

## マップの中身（data 列）に混ぜない理由

お気に入り（`_starred`）は data 列に入れているが、共同編集のゲストは data 列をまるごと保存する。
同じ方式だと、ゲストの保存でアーカイブの印が消えたり、手元の古い内容でゲストの編集を
上書きしたりするおそれがあるため、専用の列にした。
