# Budget Budget icons

Source is CritterCorp-HQ/styleguide `src/assets/cast/budget.png`, blob
220eafe581daa632afbbc166340c28f533c17a1a. Its budget.md credits the CritterCorp
content pack 0.1 concept sheet, with white matte removal and quantization upstream.
No original prompt was supplied.

In Pillow, crop the upper-right head to (860, 0, 1310, 300). Clear the shirt below
the line through (0,219), (117,222), (160,242), (215,236), (275,240), (338,251)
and (450,250) in crop coordinates. Place at (0,92) on a transparent 450 px square
for logo.png. For icons first paste black through the alpha channel expanded with
MaxFilter(5), or MaxFilter(13) at favicon size, over #19F678. Composite the head.
For maskable use a 600 px square and (75,167) to keep the head inside the central
80% diameter circle. Resize with Lanczos to 512 for logo and large icons, 192 for
the small app icon and favicon-192, 180 for Apple touch and 32 for both favicon
and favicon-32.
