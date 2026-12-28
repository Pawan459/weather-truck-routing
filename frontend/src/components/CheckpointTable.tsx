import { Fragment } from "react";
import type { Checkpoint, Condition, Reading, Route } from "../api";
import { amount, clock, dayClock, duration } from "../format";
import { RISK_NAMES } from "../risk";
import { RiskIcon, RiskLabel } from "./RiskIcon";

interface Props {
  route: Route;
  interval: number;
  activeIndex: number | null;
  onSelect(index: number): void;
  onPeek(checkpoint: Checkpoint | null): void;
}

/** Everything the map shows about a route, as a table. It is also the keyboard way in. */
export function CheckpointTable({ route, interval, activeIndex, onSelect, onPeek }: Props) {
  return (
    <div className="checkpoints">
      <h3 id="checkpoints-heading">Checkpoints on Route {route.id}</h3>
      <p className="hint">
        Every {interval} miles, with the forecast for the hour the truck arrives. The road in between
        is not checked.
      </p>
      <div className="table-scroll" tabIndex={0} role="region" aria-labelledby="checkpoints-heading">
        <table>
          <thead>
            <tr>
              <th scope="col">Mile</th>
              <th scope="col">Arrives</th>
              <th scope="col">Risk</th>
              <th scope="col">Wind mph</th>
              <th scope="col">Rain in/hr</th>
              <th scope="col">Snow in/hr</th>
            </tr>
          </thead>
          <tbody>
            {route.checkpoints.map((checkpoint, index) => {
              const previous = route.checkpoints[index - 1];
              const newDay = previous?.eta.local.slice(0, 10) !== checkpoint.eta.local.slice(0, 10);
              const newZone = previous?.eta.zone !== checkpoint.eta.zone;
              const stops = route.stops.filter(
                ({ begins }) => begins.at < checkpoint.eta.at && begins.at >= (previous?.eta.at ?? 0),
              );
              return (
                <Fragment key={checkpoint.mile}>
                  {stops.map((stop) => (
                    <tr key={stop.begins.at} className="stop">
                      <td colSpan={6}>
                        {duration(stop.minutes)} {stop.minutes > 60 ? "rest" : "break"} from{" "}
                        {dayClock(stop.begins)}
                      </td>
                    </tr>
                  ))}
                  <tr
                    data-active={index === activeIndex}
                    onPointerEnter={() => onPeek(checkpoint)}
                    onPointerLeave={() => onPeek(null)}
                  >
                    <th scope="row">
                      <button
                        type="button"
                        className="link"
                        aria-label={`Show mile ${Math.round(checkpoint.mile)} on the map`}
                        onClick={() => onSelect(index)}
                      >
                        {Math.round(checkpoint.mile).toLocaleString("en-US")}
                      </button>
                    </th>
                    <td>
                      {newDay ? dayClock(checkpoint.eta) : clock(checkpoint.eta)}
                      {newZone && ` ${checkpoint.eta.zone}`}
                    </td>
                    <td>
                      <RiskLabel risk={checkpoint.risk} />
                    </td>
                    <Value condition="wind" reading={checkpoint.wind} />
                    <Value condition="rain" reading={checkpoint.rain} />
                    <Value condition="snow" reading={checkpoint.snow} />
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Value({ condition, reading }: { condition: Condition; reading: Reading }) {
  return (
    <td>
      {reading.risk > 0 && (
        <>
          <RiskIcon risk={reading.risk} size={12} />
          <span className="visually-hidden">{RISK_NAMES[reading.risk]}, </span>
        </>
      )}
      {amount(condition, reading.value)}
    </td>
  );
}
