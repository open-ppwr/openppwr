# Third-party notices

OpenPPWR Community uses third-party packages listed in
`docs/audit/THIRD_PARTY_LICENSE_INVENTORY.md`. Those packages remain under their
respective licenses. Installed package distributions retain their upstream
license files.

## DejaVu Sans

OpenPPWR dossiers embed `DejaVuSans.ttf` from `dejavu-fonts-ttf@2.37.3`.
Required upstream copyright and permission notices follow.

Fonts are Copyright (c) Bitstream (see below). DejaVu changes are in public
domain. Glyphs imported from Arev fonts are Copyright (c) Tavmjong Bah (see
below).

### Bitstream Vera Fonts Copyright

Copyright (c) 2003 by Bitstream, Inc. All Rights Reserved. Bitstream Vera is a
trademark of Bitstream, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy of
the fonts accompanying this license ("Fonts") and associated documentation
files (the "Font Software"), to reproduce and distribute the Font Software,
including without limitation the rights to use, copy, merge, publish,
distribute, and/or sell copies of the Font Software, and to permit persons to
whom the Font Software is furnished to do so, subject to the following
conditions:

The above copyright and trademark notices and this permission notice shall be
included in all copies of one or more of the Font Software typefaces.

The Font Software may be modified, altered, or added to, and in particular the
designs of glyphs or characters in the Fonts may be modified and additional
glyphs or characters may be added to the Fonts, only if the fonts are renamed
to names not containing either the words "Bitstream" or the word "Vera".

This License becomes null and void to the extent applicable to Fonts or Font
Software that has been modified and is distributed under the "Bitstream Vera"
names.

The Font Software may be sold as part of a larger software package but no copy
of one or more of the Font Software typefaces may be sold by itself.

THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT,
TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL BITSTREAM OR THE GNOME FOUNDATION
BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING ANY GENERAL,
SPECIAL, INDIRECT, INCIDENTAL, OR CONSEQUENTIAL DAMAGES, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF THE USE OR INABILITY TO USE
THE FONT SOFTWARE OR FROM OTHER DEALINGS IN THE FONT SOFTWARE.

Except as contained in this notice, the names of Gnome, the Gnome Foundation,
and Bitstream Inc., shall not be used in advertising or otherwise to promote
the sale, use or other dealings in this Font Software without prior written
authorization from the Gnome Foundation or Bitstream Inc., respectively. For
further information, contact: fonts at gnome dot org.

### Arev Fonts Copyright

Copyright (c) 2006 by Tavmjong Bah. All Rights Reserved.

Permission is hereby granted, free of charge, to any person obtaining a copy of
the fonts accompanying this license ("Fonts") and associated documentation
files (the "Font Software"), to reproduce and distribute the modifications to
the Bitstream Vera Font Software, including without limitation the rights to
use, copy, merge, publish, distribute, and/or sell copies of the Font Software,
and to permit persons to whom the Font Software is furnished to do so, subject
to the following conditions:

The above copyright and trademark notices and this permission notice shall be
included in all copies of one or more of the Font Software typefaces.

The Font Software may be modified, altered, or added to, and in particular the
designs of glyphs or characters in the Fonts may be modified and additional
glyphs or characters may be added to the Fonts, only if the fonts are renamed
to names not containing either the words "Tavmjong Bah" or the word "Arev".

This License becomes null and void to the extent applicable to Fonts or Font
Software that has been modified and is distributed under the "Tavmjong Bah
Arev" names.

The Font Software may be sold as part of a larger software package but no copy
of one or more of the Font Software typefaces may be sold by itself.

THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT OF COPYRIGHT, PATENT,
TRADEMARK, OR OTHER RIGHT. IN NO EVENT SHALL TAVMJONG BAH BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, INCLUDING ANY GENERAL, SPECIAL, INDIRECT,
INCIDENTAL, OR CONSEQUENTIAL DAMAGES, WHETHER IN AN ACTION OF CONTRACT, TORT OR
OTHERWISE, ARISING FROM, OUT OF THE USE OR INABILITY TO USE THE FONT SOFTWARE OR
FROM OTHER DEALINGS IN THE FONT SOFTWARE.

Except as contained in this notice, the name of Tavmjong Bah shall not be used
in advertising or otherwise to promote the sale, use or other dealings in this
Font Software without prior written authorization from Tavmjong Bah. For
further information, contact: tavmjong at free dot fr.


## Runtime components redistributed in the container image (musl userland)

The runtime image (`gcr.io/distroless/static-debian13`) carries no libc of its own. Four files are copied into it
from `node:24.24.0-alpine` (Alpine 3.25.1); each is redistributed under its own licence, and this section is the
notice and the pointer to source that those licences require.

| Component | Version (Alpine package) | Licence | Corresponding source |
| --- | --- | --- | --- |
| Node.js `/nodejs/bin/node` | 24.24.0 | MIT, with the licences of bundled components in `/app/licenses/NODE_LICENSE` | <https://github.com/nodejs/node/tree/v24.24.0>; <https://nodejs.org/dist/v24.24.0/> |
| musl libc `/lib/ld-musl-x86_64.so.1` | musl 1.2.6-r7 | MIT | <https://musl.libc.org/releases/>; <https://git.alpinelinux.org/aports/tree/main/musl?h=3.25-stable> |
| GNU C++ runtime `/usr/lib/libstdc++.so.6` | libstdc++ 15.2.0-r9 (GCC 15.2.0) | GPL-3.0-or-later **with the GCC Runtime Library Exception 3.1**; Alpine's package metadata declares `GPL-2.0-or-later AND LGPL-2.1-or-later` for the `gcc` source package | <https://gcc.gnu.org/pub/gcc/releases/gcc-15.2.0/>; <https://git.alpinelinux.org/aports/tree/main/gcc?h=3.25-stable> |
| GCC runtime support `/usr/lib/libgcc_s.so.1` | libgcc 15.2.0-r9 (GCC 15.2.0) | GPL-3.0-or-later **with the GCC Runtime Library Exception 3.1** (same package metadata as above) | same as libstdc++ |

The GCC Runtime Library Exception 3.1 (<https://www.gnu.org/licenses/gcc-exception-3.1.html>) permits propagating
these libraries as part of an "Eligible Compilation Process" without the combined work falling under the GPL. The
libraries are dynamically linked and unmodified; OpenPPWR source stays under Apache-2.0.

**Written offer.** For the GPL-licensed libraries above, the complete corresponding source is the one at the
addresses in the table, which are the unmodified upstream and Alpine sources for the exact versions shipped. If an
address stops resolving, open an issue at <https://github.com/open-ppwr/openppwr/issues> and the source for the
shipped version is provided on request, for at least three years after the release that contains it.

**musl** — Copyright © 2005-2020 Rich Felker, et al. Released under the MIT licence: permission is hereby granted,
free of charge, to any person obtaining a copy of this software and associated documentation files, to deal in the
software without restriction, subject to the copyright notice and this permission notice being included in all copies
or substantial portions of the software. The software is provided "as is", without warranty of any kind.

**Distroless base.** `gcr.io/distroless/static-debian13` contains only `base-files`, `media-types`, `netbase`,
`tzdata` and `ca-certificates`. Each Debian package ships its licence text in the image at
`/usr/share/doc/<package>/copyright`, and its source is available from <https://sources.debian.org/> for the
package version recorded in the image's SBOM.
