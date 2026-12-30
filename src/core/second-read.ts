/**
 * What a source of this library may have, besides what `PersistableSource` says. It isn't
 * exported, since an app has nothing to do then.
 */
export interface SecondReadSource {
  /**
   * After a load that couldn't read, the first change reads again. No listener hears of
   * that, but a form has to know what somebody types meanwhile.
   */
  onSecondRead?: (isLoading: boolean) => void;
}
