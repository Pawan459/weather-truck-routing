import type { Checkpoint, Condition } from "../api";
import { amount, fullTime, pounds } from "../format";
import { RiskLabel } from "./RiskIcon";

const CONDITIONS: [Condition, string][] = [
  ["wind", "Wind"],
  ["rain", "Rain"],
  ["snow", "Snow"],
];

interface Props {
  routeId: string;
  checkpoint: Checkpoint;
  loadLb: number;
}

export function CheckpointPopup({ routeId, checkpoint, loadLb }: Props) {
  return (
    <div className="popup">
      <p className="popup-title">
        Route {routeId}, mile {Math.round(checkpoint.mile).toLocaleString("en-US")}
        {checkpoint.road && ` on ${checkpoint.road}`}
      </p>
      <p>Arrives {fullTime(checkpoint.eta)}</p>
      <p className="popup-risk">
        <RiskLabel risk={checkpoint.risk} />
      </p>
      <table>
        <tbody>
          {CONDITIONS.map(([condition, name]) => (
            <tr key={condition}>
              <th scope="row">{name}</th>
              <td>{amount(condition, checkpoint[condition].value)} {condition === "wind" ? "mph" : "in/hr"}</td>
              <td>
                <RiskLabel risk={checkpoint[condition].risk} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {checkpoint.raised_by_load && (
        <p>The {pounds(loadLb)} load raises the wind risk by one level.</p>
      )}
      {checkpoint.gust_mph !== null && (
        <p className="hint">Gusts to {checkpoint.gust_mph.toFixed(1)} mph, not scored.</p>
      )}
    </div>
  );
}
