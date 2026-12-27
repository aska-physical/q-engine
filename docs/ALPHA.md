# Testing the alpha

This is for the person trying Q-Engine on real jobs. It takes about 20 minutes.

**What it does.** You open a blueprint PDF. You get amounts off it, either read automatically or traced by you. You say which material goes with which amount. It works out what to order, in the packs the material is sold in, and prices it by delivery.

**What to believe.** An amount marked *verified* was proven from the drawing: the dimensions add up, and they match the lines as drawn. An amount marked *by hand* is as good as your clicks and your scale. Do not buy from this version without checking it against your own takeoff. Finding where the two differ is the point of the test.

**Where your files go.** Nowhere. The app has no server. Drawings are read in the browser and forgotten when you close the page. Your prices, your recipe and your traces are kept in that browser on that computer until you press *Clear everything saved here*.

## Start it

Open `q-engine-alpha.html` with a double click. Use a current Chrome, Edge, Firefox or Safari on a computer. A phone works for looking but is slow for tracing.

You land on a made-up cottage with made-up prices, already quoted. Press **2 Quote** to see it.

## The test

1. **Open one of your own drawings**, one you have already done a takeoff for. Most real drawings will say *This one needs you*. That is expected.
2. **Set the scale.** Press *Set the scale*, then *Click a known dimension*. Click both ends of a printed dimension and type its length. Pick a long one.
3. **Check the scale.** Press *Check it* and do the same with a second dimension running the other way. If the two disagree by more than 1%, the app will not price from that sheet.
4. **Trace** three things you know the answer to: one area, one length, one count. Name them.
5. **Load your prices.** On the Quote tab, open *See and edit prices*, then *Download as spreadsheet*. Replace the rows with your own in Excel, save as CSV, and drop the file on the page. Then type your tax rate.
6. **Add materials.** Say which amount each one goes with. Open a line to see its arithmetic.
7. **Print the quote** and download the *Order list*.
8. **Save the recipe**, open a second drawing, and press *Use my recipe*.

## What to write down

For each drawing:

| | Your takeoff | Q-Engine | Minutes, yours | Minutes, Q-Engine |
|---|---|---|---|---|
| Area | | | | |
| Length | | | | |
| Count | | | | |
| Total | | | | |

Then three questions:

- Where did you stop and wonder what to do next?
- Which material could you not express?
- Would you have sent that quote? If not, what was missing?

When something goes wrong, press **Report a problem** at the bottom. It builds a short text you can copy or download and send back. It holds no drawing, file name, price or customer.

## Price list columns

| Column | Meaning | Example |
|---|---|---|
| `code` | Short name: capitals, digits, `_`, `.` or `-` | `DRYWALL_4X8` |
| `description` | What the customer reads | `1/2 in drywall, 4x8 sheet` |
| `unit` | What the price is per: `ea` `lf` `ft` `m` `sqft` `m2` `cuft` `cy` `m3` `kg` `lb` `t` | `ea` |
| `material_dollars` `labour_dollars` `equipment_dollars` | Price per unit. Labour and equipment count only for *Supply and install* | `18.50` |
| `waste_factor` | Extra to order, as a fraction | `0.10` for 10% |
| `min_billable_qty` | The least you can order | `1` |
| `order_multiple` | Sold in steps of this many units. `0` means any amount | `0.25` for concrete by the quarter cube |

## Known limits

- One PDF per project. If the drawing is revised, trace the new one; your recipe carries over.
- Automatic reading needs a plan plotted from CAD with line-work lettering, square corners, room-by-room dimensions and a scale bar. Everything else is traced.
- Lengths and areas are flat. A sloped roof or a stair needs its true length worked out by you.
- Excel files have to be saved as CSV first.
- Locked PDFs have to be unlocked first.
