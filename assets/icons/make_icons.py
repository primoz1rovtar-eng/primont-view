import cairocffi as cairo, math, sys
SAFE=float(sys.argv[1]) if len(sys.argv)>1 else 1.36
def icon(S, out, pad_frac=0.098, bg=True, safe=1.0, full=False):
    surf=cairo.ImageSurface(cairo.FORMAT_ARGB32,S,S); c=cairo.Context(surf)
    k=S/1024
    if full:
        c.scale(k,k); g=cairo.LinearGradient(0,0,0,1024); g.add_color_stop_rgb(0,.10,.10,.11); g.add_color_stop_rgb(1,0,0,0)
        c.rectangle(0,0,1024,1024); c.set_source(g); c.fill(); c.identity_matrix()
    elif bg:
        # macOS-style rounded square (824 of 1024, radius ~185)
        m=1024*pad_frac; w=1024-2*m; r=185
        c.scale(k,k)
        c.new_sub_path()
        c.arc(m+w-r,m+r,r,-math.pi/2,0); c.arc(m+w-r,m+w-r,r,0,math.pi/2)
        c.arc(m+r,m+w-r,r,math.pi/2,math.pi); c.arc(m+r,m+r,r,math.pi,1.5*math.pi); c.close_path()
        g=cairo.LinearGradient(0,m,0,m+w); g.add_color_stop_rgb(0,.10,.10,.11); g.add_color_stop_rgb(1,0,0,0)
        c.set_source(g); c.fill_preserve()
        c.set_source_rgba(1,1,1,.10); c.set_line_width(3); c.stroke()
        c.identity_matrix()
    # logo content box (original 156x180 aspect), centred
    c.scale(k,k); c.translate(512,512); c.scale(safe,safe)
    s=690/720   # logo drawn in 624x720 space scaled to 560 tall
    c.scale(s,s); c.translate(-312,-365)
    # house
    c.set_source_rgb(.72,.72,.72); c.set_line_width(52); c.set_line_cap(cairo.LINE_CAP_ROUND); c.set_line_join(cairo.LINE_JOIN_ROUND)
    c.move_to(592,300); c.line_to(318,42); c.line_to(30,300)
    c.line_to(30,640); c.curve_to(30,672,46,688,78,688); c.line_to(540,688)
    c.stroke()
    def txt(t,x,y,size,rgb,font="Poppins",wt=cairo.FONT_WEIGHT_NORMAL):
        c.select_font_face(font,cairo.FONT_SLANT_NORMAL,wt); c.set_font_size(size)
        c.move_to(x,y); c.set_source_rgb(*rgb); c.show_text(t); return c.text_extents(t)[4]
    c.select_font_face("Poppins Light"); 
    x=58; y=430; sz=162
    x+=txt("Pri",x,y,sz,(.62,.62,.63),"Poppins Light")
    txt("Mont",x,y,sz,(1,.19,.19),"Poppins Light")
    c.select_font_face("Poppins Light"); c.set_font_size(118); w=c.text_extents("View")[4]
    txt("View",312-w/2+20,580,118,(.62,.62,.63),"Poppins Light")
    surf.write_to_png(out)
for S in (1024,512,192,180,32): icon(S,f"/home/claude/icon/v2-icon-{S}.png",full=True,safe=SAFE)
icon(512,"/home/claude/icon/v4-icon-maskable-512.png",full=True,safe=1.07)
icon(1024,"/home/claude/icon/v4-icon-maskable-1024.png",full=True,safe=1.07)
