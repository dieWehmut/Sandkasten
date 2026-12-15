-- Dedicated public Sandkasten database only. Keeps active jobs untouched.
BEGIN;
CREATE INDEX IF NOT EXISTS sandkasten_finished_for_expiry
    ON public.jobs(finished_at DESC, job_id) WHERE finished_at IS NOT NULL;
CREATE OR REPLACE FUNCTION public.sandkasten_prune_finished()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
BEGIN
    IF pg_try_advisory_xact_lock(173671337, 818225) THEN
        DELETE FROM public.jobs AS expired
        WHERE expired.finished_at IS NOT NULL AND (
            expired.finished_at < statement_timestamp() - INTERVAL '1 hour'
            OR expired.job_id IN (
                SELECT job_id FROM public.jobs WHERE finished_at IS NOT NULL
                ORDER BY finished_at DESC, job_id OFFSET 512
            )
        );
    END IF;
    RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION public.sandkasten_prune_finished() FROM PUBLIC;
DROP TRIGGER IF EXISTS sandkasten_prune_finished ON public.jobs;
CREATE TRIGGER sandkasten_prune_finished AFTER INSERT ON public.jobs
    FOR EACH STATEMENT EXECUTE FUNCTION public.sandkasten_prune_finished();
COMMIT;
