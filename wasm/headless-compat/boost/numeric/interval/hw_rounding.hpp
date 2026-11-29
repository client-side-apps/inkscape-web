// SPDX-License-Identifier: BSL-1.0
// WebAssembly (wasm32) fallback for Boost.Numeric.Interval hardware rounding:
// WebAssembly executes IEEE-754 round-to-nearest without FPU rounding-mode
// control registers. Provide the standard exact/no-state rounding specialization.
#ifndef BOOST_NUMERIC_INTERVAL_HW_ROUNDING_HPP
#define BOOST_NUMERIC_INTERVAL_HW_ROUNDING_HPP

#include <boost/config.hpp>
#include <boost/numeric/interval/rounding.hpp>
#include <boost/numeric/interval/rounded_arith.hpp>

namespace boost {
namespace numeric {
namespace interval_lib {

template<>
struct rounded_math<float>
  : save_state_nothing<rounded_arith_exact<float> >
{};

template<>
struct rounded_math<double>
  : save_state_nothing<rounded_arith_exact<double> >
{};

template<>
struct rounded_math<long double>
  : save_state_nothing<rounded_arith_exact<long double> >
{};

} // namespace interval_lib
} // namespace numeric
} // namespace boost

#endif // BOOST_NUMERIC_INTERVAL_HW_ROUNDING_HPP
