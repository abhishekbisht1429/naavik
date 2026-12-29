/** One tag's curves of the sessions compared (`ComparisonSearch`), wherever they are drawn (the Comparisons page; a
 * mission's overview): a line per session and each seed group's band, kept up to date while sessions run; zoomed
 * into a long curve, the range looked at is asked for in full detail and drawn in place of the reduced one. */

import { type Curves, useCurves, useCurvesShown } from "../../api/presentation";
import { CurvesFigure, useFigurePreferences } from "../../ui/figures";
import { Loading } from "../../ui/Loading";
import { type ComparisonSearch, comparisonQuery } from "./search";

export function TagCurves({ tag, search, label, named = (curves) => curves, detailed = true }: {
  tag: string;
  search: ComparisonSearch;
  /** What the figure is called. */
  label: string;
  /** The curves with their groups and lines named as the reader knows them (left out: as the bridge names them). */
  named?: (curves: Curves) => Curves;
  /** False: the curves are drawn as first read, a range zoomed into not asked for in full detail (where `named`
   * moves lines along the axis, a range of the drawing is not that range of every run). */
  detailed?: boolean;
}) {
  const [{ pointsPerLine, comparedEveryMs }] = useFigurePreferences();
  const query = { ...comparisonQuery(search), quantity: tag, max_points: pointsPerLine };
  const curves = useCurves(query, { refetchInterval: comparedEveryMs ?? false });
  const shown = useCurvesShown(curves.data);
  const detail = useCurves({ ...query, ...shown.detail }, { enabled: shown.detail !== null, refetchInterval: comparedEveryMs ?? false, gcTime: 0 });
  return (
    <Loading query={curves}>
      {(drawn) => drawn && (
        <CurvesFigure curves={named(drawn)} detail={shown.detail !== null && detail.data ? named(detail.data) : null} label={label}
          onShown={detailed ? shown.onShown : undefined} />
      )}
    </Loading>
  );
}
