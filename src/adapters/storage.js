export function stateStore({ db, userId }) {
  const doc = () => db.doc(`data/users/${userId}/state`);
  return {
    load: async () => {
      const snap = await doc().get();
      return snap.exists ? snap.data() : null;
    },
    save: (state) => doc().set(state),
    reset: () => doc().delete(),
  };
}
