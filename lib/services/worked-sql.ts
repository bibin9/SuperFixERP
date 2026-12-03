/**
 * SQL for the hours worked from the time_event rows the filter picks (alias e), each technician's overlapping spans
 * counted once (a tap clocks every line of the job card).
 */
export function workedHoursSql(filter: string) {
  return `(SELECT coalesce(sum(extract(epoch FROM g.e - g.s)), 0) / 3600 FROM (
     SELECT tech, min(s) s, max(e) e FROM (
       SELECT tech, s, e, sum(CASE WHEN pe >= s THEN 0 ELSE 1 END) OVER (PARTITION BY tech ORDER BY s, e) grp FROM (
         SELECT tech, s, e, max(e) OVER (PARTITION BY tech ORDER BY s, e ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) pe FROM (
           SELECT x.technician_id tech, x.at s, coalesce(x.nx, now()) e FROM (
             SELECT e.technician_id, e.kind, e.at, lead(e.at) OVER (PARTITION BY e.technician_id, e.job_line_id ORDER BY e.at, e.created_at) nx
               FROM time_event e WHERE ${filter}) x WHERE x.kind IN ('clock_in','resume')) iv) m) gg GROUP BY tech, grp) g)`;
}
