# Testing the alpha

This is for the person trying Q-Engine on real jobs. It takes about 30 minutes.

**What it does.** You open a blueprint PDF. You get amounts off it, either read automatically or traced by you. You say which material goes with which amount. It works out what to order, in the packs the material is sold in, and prices it by delivery.

**What to believe.** An amount marked *verified* was proven from the drawing: the dimensions add up, and they match the lines as drawn. An amount marked *by hand* is as good as your clicks and your scale. Do not buy from this version without checking it against your own takeoff. Finding where the two differ is the point of the test.

**Where your files go.** Nowhere. The app has no server. The drawing is read on your computer and not kept. Your prices, recipe, company details, quotes and traces are kept in that browser until you press *Clear everything saved here*.

## Start it

Open `q-engine-alpha.html` with a double click. Use a current version of Chrome or Edge on a computer. Firefox and Safari have not been tried yet, so say how they went. A phone works for looking and is slow for tracing.

You land on a made-up cottage with made-up prices, already quoted. Press **2 Quote** to see it.

## The test

1. **Open one of your own drawings**, one you have already done a takeoff for. Expect *Ready to measure by hand*. That is the normal answer for most drawings today. *This one needs you* means something else: the reader got part way and found a fault worth looking at.
2. **Set the scale.** Choose the scale written on the drawing and press *Use it*. Better, press *Click a known dimension*, click both ends of a long one, and type its length with its unit. Scroll to zoom in before each click and drag to move the sheet. Clicking on a sheet shown whole is not accurate enough.
3. **Check the scale.** Press *Check it* and do the same with a second dimension running the other way. PDFs get shrunk to fit paper, sometimes more one way than the other, and this is what catches it. If the two disagree by more than 1%, the app will not price lengths or areas from that sheet until it is sorted out. Counts need no scale, so they still stand.
4. **Trace** three things you know the answer to: one area, one length, one count. Name them. Corners jump to the nearest line end; press *Snap* to turn that off. Hold Shift for a straight line. Enter finishes. Tracing a room gives you its floor and the length around its edge, so trace it once for flooring, baseboard and paint.
5. **Load your prices.** On the Quote tab, open *See and edit prices*, then *Download as spreadsheet*. Replace every row under the headings with your own, including the one that starts with `# source`: that row is what marks the list as made up. Save as CSV and drop the file on the page. If the app still says *Sample prices*, press *These are my real prices now*.
6. **Set what a spreadsheet does not say**: tax, overhead, profit, the fixed charge and the currency. You do this once. Loading a newer list keeps them.
7. **Add materials.** Say which amount each one goes with. If it is sold differently from how it is measured, say how much one covers: *1 for every 32 sq ft*. Open a line to see its arithmetic.
8. **Print the quote** and download the *Order list*. Fill in *Customer and terms* first. The quote is what the customer sees. The order list has your costs in it.
9. **Save the recipe** and open a second drawing. Trace the same kinds of things and **give them the same names**, then press *Use my recipe* with that sheet showing. The lines find their amounts by name. The other order works too: lines wait, and fill in when you trace what they want. For a job with several floors, press it once on each floor's sheet, after tracing that floor.

If the app reads a sheet by itself, it asks you one thing: did it find every wall? Compare the blue walls with the drawing before you answer. It cannot know what it did not see.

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
| `unit` | What the price is per: `ea` `lf` `ft` `m` `sqft` `m2` `cuft` `cy` `m3` `kg` `lb` `ton` `t` `sqyd` | `ea` |
| `material_dollars` `labour_dollars` `equipment_dollars` | Price per unit. Labour and equipment count only for *Supply and install* | `18.50` |
| `waste_factor` | Extra to order, as a fraction or a percentage | `0.10` or `10%` |
| `min_billable_qty` | The least you can order | `1` |
| `order_multiple` | Sold in steps of this many units. `0` or blank means any amount | `0.25` for concrete by the quarter cube |

Your own headings mostly work too, such as `Price`, `Labor` or `Waste`, and so do units like `each`, `sq ft` and `SY`. Mind the two tons: `ton` is the US ton of 2,000 lb and `t` is the metric tonne of 1,000 kg, 10% more. If a column for labour, equipment, waste or the least you can order is missing, the app uses 0 and tells you. A missing material price is never taken as 0. If any row is wrong, nothing is loaded. The first eight bad rows are listed, with a count of the rest.

## Known limits

- **One scale per sheet.** For a plan and a detail at different scales on one page, trace the plan and type the detail's amounts on the Quote tab.
- **No dimensions on the sheet?** You can use the printed scale without checking it, and the quote will say so.
- Openings are not taken off walls. To take one out of an area, press *Cut out* and trace it.
- Automatic floor area runs to the middle of the walls. Automatic reading needs a plan plotted from CAD with line-work lettering, square corners, room-by-room dimensions and a scale bar.
- Lengths and areas are flat. For a sloped roof or a stair, work out the true length yourself.
- One PDF per project. If the drawing is revised, trace the new one. Your recipe carries over.
- *Supply only* leaves out labour and equipment but keeps the fixed charge. Set it to 0 if it should not be there.
- The amounts in the sample recipe, such as studs per foot, are rules of thumb. Put in your own.
- **A project file holds your prices, markup and customer details.** It does not hold the drawing. Think before you send one.
- Excel files have to be saved as CSV first. Locked PDFs have to be unlocked first.
