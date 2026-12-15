/- Executable acceptance checks for CAD wall circuits and measured chains.
   One integer lattice for the entire page. All products are unbounded. -/
namespace Takeoff

structure Scale where
  num : Nat
  den : Nat
  grid : Nat

structure Span where
  ticks : Nat
  length : Nat

-- Tick = 1/10000 paper point. Length = 1/grid model inch.
def agrees (s : Scale) (a : Span) : Bool :=
  let u := a.ticks * s.num * s.grid
  let v := a.length * 720000 * s.den
  let eps := 80 * s.num * s.grid
  decide (a.ticks > 0 ∧ a.length > 0 ∧ u ≤ v + eps ∧ v ≤ u + eps)

def checkChain (s : Scale) (outside : Span) (parts : List Span) : Bool :=
  !parts.isEmpty && agrees s outside && parts.all (agrees s) &&
    (parts.map Span.length).sum == outside.length

theorem chain_sound (s : Scale) (outside : Span) (parts : List Span)
    (h : checkChain s outside parts = true) :
    parts ≠ [] ∧ (parts.map Span.length).sum = outside.length ∧
    ∀ a ∈ outside :: parts,
      a.ticks > 0 ∧ a.length > 0 ∧
      a.ticks * s.num * s.grid ≤ a.length * 720000 * s.den + 80 * s.num * s.grid ∧
      a.length * 720000 * s.den ≤ a.ticks * s.num * s.grid + 80 * s.num * s.grid := by
  simp only [checkChain, Bool.and_eq_true, beq_iff_eq, List.all_eq_true] at h
  refine ⟨?_, h.2, ?_⟩
  · intro hempty
    rw [hempty] at h
    exact Bool.noConfusion h.1.1.1
  · intro a ha
    have ha' : agrees s a = true := by
      rcases List.mem_cons.mp ha with h₁ | h₂
      · rw [h₁]
        exact h.1.1.2
      · exact h.1.2 a h₂
    exact of_decide_eq_true ha'

abbrev Pt := Int × Int
def wedge (a b : Pt) : Int := a.1 * b.2 - b.1 * a.2
def distance (a b : Pt) : Int := (a.1 - b.1).natAbs + (a.2 - b.2).natAbs
def axis (a b : Pt) : Bool := (a.1 == b.1) != (a.2 == b.2)

def integral (f : Pt → Pt → Int) (start : Pt) : List Pt → Int
  | [] => 0
  | b :: rest => f start b + integral f b rest

def endsAt (start : Pt) : List Pt → Pt
  | [] => start
  | b :: rest => endsAt b rest

def rectilinear (start : Pt) : List Pt → Bool
  | [] => true
  | b :: rest => axis start b && rectilinear b rest

def checkRoom (a p : Int) (start : Pt) (walk : List Pt) : Bool :=
  decide (0 < a ∧ 0 < p ∧ 4 ≤ walk.length) &&
  rectilinear start walk && (endsAt start walk == start) &&
  (integral wedge start walk == a) && (integral distance start walk == p)

-- Against any vertex potential, including every vertex or cut indicator.
theorem telescope (f : Pt → Int) (s : Pt) (l : List Pt) :
    integral (fun u v => f v - f u) s l = f (endsAt s l) - f s := by
  induction l generalizing s with
  | nil => simp [integral, endsAt]
  | cons a as ih =>
    rw [integral, ih, endsAt]
    omega

theorem room_sound (a p : Int) (s : Pt) (l : List Pt) (h : checkRoom a p s l = true) :
    rectilinear s l = true ∧ endsAt s l = s ∧
    integral wedge s l = a ∧ integral distance s l = p ∧
    ∀ f : Pt → Int, integral (fun u v => f v - f u) s l = 0 := by
  simp only [checkRoom, Bool.and_eq_true, beq_iff_eq] at h
  refine ⟨h.1.1.1.2, h.1.1.2, h.1.2, h.2, ?_⟩
  intro f
  rw [telescope, h.1.1.2, Int.sub_self]

def pairs : List Nat → Option (List Span)
  | [] => some []
  | a :: b :: xs => (pairs xs).map (Span.mk a b :: ·)
  | _ => none

def points : List Int → Option (List Pt)
  | [] => some []
  | a :: b :: xs => (points xs).map ((a,b) :: ·)
  | _ => none

structure Room where
  twiceArea : Int
  perimeter : Int
  start : Pt
  walk : List Pt

def validRoom (r : Room) : Bool :=
  checkRoom r.twiceArea r.perimeter r.start r.walk

def building (rooms : List Room) (outside : Room) (wall : Int) : Bool :=
  !rooms.isEmpty && (outside :: rooms).all validRoom &&
    ((rooms.map Room.twiceArea).sum == outside.twiceArea) &&
    ((rooms.map Room.perimeter).sum + outside.perimeter == 2 * wall)

theorem building_sound (rooms : List Room) (outside : Room) (wall : Int)
    (h : building rooms outside wall = true) :
    (rooms.map Room.twiceArea).sum = outside.twiceArea ∧
    (rooms.map Room.perimeter).sum + outside.perimeter = 2 * wall ∧
    ∀ r ∈ outside :: rooms, integral wedge r.start r.walk = r.twiceArea ∧
      integral distance r.start r.walk = r.perimeter ∧
      ∀ f : Pt → Int, integral (fun u v => f v - f u) r.start r.walk = 0 := by
  simp only [building, Bool.and_eq_true, beq_iff_eq, List.all_eq_true] at h
  refine ⟨h.1.2, h.2, ?_⟩
  intro r hr
  exact (room_sound _ _ _ _ (h.1.1.2 r hr)).2.2

def readRoom (line : List String) : Option Room := do
  let "F" :: data := line | none
  let a :: p :: x :: y :: tail ← data.mapM String.toInt? | none
  return ⟨a,p,(x,y),← points tail⟩

structure Chain where
  outside : Span
  parts : List Span

def stations (offset : Int) : List Span → List Int
  | [] => [offset]
  | a :: rest => offset :: stations (offset + a.length) rest

def coordinates (c : Chain) := stations 0 c.parts

-- Connect the geometry witness to actual cumulative measured positions.
def aligned (x y : Chain) (rs : List Room) : Bool :=
  let xs := coordinates x
  let ys := coordinates y
  rs.all fun r => (r.start :: r.walk).all fun p => xs.contains p.1 && ys.contains p.2

theorem aligned_sound (x y : Chain) (rs : List Room) (h : aligned x y rs = true) :
    ∀ r ∈ rs, ∀ p ∈ r.start :: r.walk,
      p.1 ∈ coordinates x ∧ p.2 ∈ coordinates y := by
  simp only [aligned, List.all_eq_true, Bool.and_eq_true, List.contains_iff_mem] at h
  exact h

def gate (s : Scale) (x y b : Chain) (rooms : List Room) (ext : Room) (w : Nat) : Bool :=
  [x,y,b].all (fun c => checkChain s c.outside c.parts) &&
    aligned x y (ext :: rooms) && building rooms ext w

theorem gate_sound (s : Scale) (x y b : Chain) (rooms : List Room) (ext : Room) (w : Nat)
    (h : gate s x y b rooms ext w = true) :
    (∀ c ∈ [x,y,b], (c.parts.map Span.length).sum = c.outside.length ∧
        ∀ a ∈ c.outside :: c.parts, agrees s a = true) ∧
    (∀ r ∈ ext :: rooms, ∀ p ∈ r.start :: r.walk,
       p.1 ∈ coordinates x ∧ p.2 ∈ coordinates y) ∧
    (rooms.map Room.twiceArea).sum = ext.twiceArea ∧
    (rooms.map Room.perimeter).sum + ext.perimeter = 2 * (w : Int) := by
  simp only [gate, Bool.and_eq_true, List.all_eq_true] at h
  have totals := building_sound _ _ _ h.2
  refine ⟨?_, aligned_sound _ _ _ h.1.2, totals.1, totals.2.1⟩
  intro c hc
  have link := chain_sound _ _ _ (h.1.1 c hc)
  refine ⟨link.2.1, ?_⟩
  intro a ha
  exact decide_eq_true (link.2.2 a ha)

def readChain (tag : String) (line : List String) : Option Chain := do
  let label :: data := line | none
  if label != tag then none else
  let a :: parts ← pairs (← data.mapM String.toNat?) | none
  return ⟨a,parts⟩

def check (input : String) : Option Bool := do
  let head :: x :: y :: b :: ext :: rows := (input.splitOn "\n").map (·.splitOn " ") | none
  let [n,d,g,w] ← head.mapM String.toNat? | none
  if n == 0 || d == 0 || g == 0 then return false
  return gate ⟨n,d,g⟩ (← readChain "X" x) (← readChain "Y" y) (← readChain "B" b)
    (← rows.mapM readRoom) (← readRoom ext) w

def accepts (input : String) : Bool := check input == some true

end Takeoff

#print axioms Takeoff.chain_sound
#print axioms Takeoff.room_sound
#print axioms Takeoff.building_sound
#print axioms Takeoff.gate_sound
