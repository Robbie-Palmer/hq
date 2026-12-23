export const benefit = `Statement date 2 June 2026
Total amount of money on 55 April 22002266
Last year
Total amount of money in your account on 6 April 2025 £10,000
This year
You've saved into your account £500
Your employer has added £100
The Government has added through tax relief £125
After charges, the value of your investment has gone down by £25
You've transferred money in from another pension scheme £500
You've transferred out to another pension scheme £180
Money you’ve taken from your pension scheme as benefits £20
Total amount of money in your account on 5 April 2026 £11,000
If your money had been transferred to another pension scheme on 5 April 2026, we
would have sent £11,000
2. How much money you could have on 1 May 2050 (when you
have told us you plan to retire)
Your account could be worth £23,000
That income could be worth £1,234 a year
We've assumed that your investments will grow at an average of 3.50% a year (after inflation).
We assume an inflation rate of 2.00% each year.`;

export const confirmation = `Your pension transfer from Example Pensions to Vanguard has been completed.
Transfer Statement
Transferring pension scheme Policy number Transfer
method Transfer Value Received Transfer type
Example Pensions EX01234 Cash £100.00 Accumulation`;

function fees(product: string, balance: string) {
  return `${product} Costs and Charges Disclosure
Account Balance £${balance} Total Costs and Charges [1]
Account Fees £1.00 0.12%[3]
Fund Management Costs[4] £2.00 0.25%
Total £3.00 0.37%
${product} - Fund Management Costs
Investment name One-off (and as a %) On-going (and as a %)
Transactional (and as a %) Incidental (and as a %) Total
Total £0.00 (0.00%) £1.90 (0.23%) £0.10 (0.02%) £0.00 (0.00%) £2.00 (0.25%)`;
}

export const charges = `Total Costs and Charges Account Balance £150.52
Account fee £2.00 0.12% Fund Management Costs £4.00 0.25% Total £6.00 0.37%
${fees("ISA", "50.51")}
${fees("Vanguard Personal Pension", "100.00")}`;

export const statement = `Your Regular Statement
for 1 January 2026 to 31 March 2026
Product Value on 1 January 2026 Value on 31 March 2026
ISA £0.50 £50.51
Vanguard Personal Pension £0.00 £100.00
Account total £0.50 £150.52
Your ISA summary
Your ISA investments at 31 March 2026
Description Quantity Price Value
Vanguard Example Fund
Accumulation
2.00 £25.00 £50.00
Cash account - - £0.51
Activity from 01/01/2026 to 31/03/2026 for your ISA
The transaction date is the date we carried out the activity.
Transaction date Transaction details Cash amount Cash balance
02/01/2026 Cash Account Interest £0.01 £0.51
03/01/2026 Account fee charged -£3.00 -£2.49
03/01/2026 Account fee cleared £3.00 £0.51
10/01/2026 Deposit for Investment
Purchases
£50.00 £50.51
12/01/2026 Bought 2.0000 Example Fund
Accumulation
-£50.00 £0.51
Your Vanguard Personal Pension summary
Cash for transfer of NPR £100.00
Your Vanguard Personal Pension investments at 31 March
2026
Description Quantity Price Value
Vanguard Example Fund Accumulation
4.00 £25.00 £100.00
Cash account - - £0.00
Activity from 01/01/2026 to 31/03/2026 for your
Vanguard Personal Pension
The transaction date is the date we carried out the activity.
Transaction date Transaction details Cash amount Cash balance
01/01/2026 Deposit via direct credit £100.00 £100.00
02/01/2026 Bought 4 Example Fund Accumulation -£100.00 £0.00`;

export const note = `ISA - buy transaction details
Fund name - Vanguard Example Fund
Accumulation
Fund manager: Example
Security identification number
(ISIN): GB00BD3RZ582
Order reference: TEST123
Order date and time: 10 Jan 2026 17:15:36
Transaction date and time: 11 Jan 2026 21:00:00.000
Unit price: £25.000000
Number of units purchased: 2.0000
Amount invested: £50.00`;

export const combined = `${statement.replace("Statement", "Statement & Annual Cost and Charges Statement")}\n${charges}`;
