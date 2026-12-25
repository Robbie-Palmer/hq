#include "satellite_swarm/orbit.hpp"

using satellite_swarm::simulation::Sgp4Orbit;
using satellite_swarm::simulation::TwoLineElementSet;

int main() {
  const TwoLineElementSet elements{
      "1 00005U 58002B   00179.78495062  .00000023  00000-0  28098-4 0  4753",
      "2 00005  34.2682 348.7242 1859667 331.7664  19.3264 10.82419157413667"};
  const Sgp4Orbit orbit(elements);
  const auto result = orbit.propagate(orbit.epochUnixMilliseconds());
  return result.teme.epoch_unix_milliseconds == orbit.epochUnixMilliseconds() ? 0 : 1;
}
