-- Deploy via jaothui-frontend's migration lineage. One shared KUB quota.
BEGIN;
SET LOCAL lock_timeout='3s';
CREATE TABLE buffalo_integrity.rpc_budget (
  provider text PRIMARY KEY CHECK (provider='kub'),
  http_at timestamptz NOT NULL DEFAULT now(),
  methods_at timestamptz NOT NULL DEFAULT now(),
  blocked_until timestamptz,
  probe uuid,
  probe_until timestamptz
);
INSERT INTO buffalo_integrity.rpc_budget(provider) VALUES ('kub');
ALTER TABLE buffalo_integrity.rpc_budget ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON buffalo_integrity.rpc_budget FROM PUBLIC;
-- Two leaky buckets. Allow a small burst and reserve headroom for confirming
-- signed transactions. Timestamps are taken AFTER obtaining the row lock.
CREATE FUNCTION buffalo_integrity.claim_rpc(n integer, priority text, token uuid)
 RETURNS TABLE(wait_ms integer, probe_id text, reserved boolean) LANGUAGE plpgsql SECURITY INVOKER
 SET search_path = pg_catalog AS $$
DECLARE b buffalo_integrity.rpc_budget%ROWTYPE;
 t timestamptz; h timestamptz; m timestamptz; reserve integer; due timestamptz;
BEGIN
 IF n IS NULL OR n NOT BETWEEN 1 AND 8 OR token IS NULL OR priority IS NULL
 OR priority NOT IN ('signed','write','lookup') THEN RAISE EXCEPTION 'Invalid RPC permit'; END IF;
 SELECT * INTO STRICT b FROM buffalo_integrity.rpc_budget WHERE provider='kub' FOR UPDATE;
 t := clock_timestamp();
 reserve := CASE priority WHEN 'signed' THEN 0 WHEN 'write' THEN 1 ELSE 2 END;
 h := greatest(t,b.http_at) + interval '65 ms';
 m := greatest(t,b.methods_at) + n * interval '25 ms';
 due := greatest(b.blocked_until, b.probe_until,
   h - (6-reserve)*interval '65 ms', m - (20-4*reserve)*interval '25 ms');
 IF due>t THEN
   -- Reserve a bounded future slot. Provider cooldown always wins.
   reserved := b.blocked_until IS NULL AND due<=t+interval '3 seconds';
   IF reserved THEN
     UPDATE buffalo_integrity.rpc_budget SET http_at=h, methods_at=m WHERE provider='kub';
   END IF;
   RETURN QUERY SELECT least(2147483647,ceil(extract(epoch from due-t)*1000))::integer,NULL::text,reserved;
   RETURN;
 END IF;
 IF b.blocked_until IS NULL THEN token := NULL; END IF;
 UPDATE buffalo_integrity.rpc_budget SET http_at=h, methods_at=m, probe=token,
   probe_until=CASE WHEN token IS NOT NULL THEN t + interval '12 seconds' END
   WHERE provider='kub';
 RETURN QUERY SELECT 0,token::text,false;
END $$;
REVOKE ALL ON FUNCTION buffalo_integrity.claim_rpc(integer,text,uuid) FROM PUBLIC;
COMMIT;
