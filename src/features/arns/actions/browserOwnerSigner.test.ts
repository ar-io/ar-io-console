import { createPublicKey, verify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  Keypair,
  PublicKey,
  SystemProgram,
  TransactionMessage,
  VersionedTransaction,
} from '@solana/web3.js';

import {
  WALLET_CHANGED_TRANSACTION_MESSAGE,
  assertOwnerSlotOnly,
  browserArNSOwnerSigner,
  signAsFirstSigner,
} from './browserOwnerSigner';
import { SIGN_ORDER_SESSION_KEY } from './signOrderSwitch';

const BLOCKHASH = '11111111111111111111111111111111';

/** A two-signer transaction shaped like Turbo's: fee payer + ANT owner. */
function buildTransaction(feePayer: Keypair, owner: Keypair) {
  const message = new TransactionMessage({
    payerKey: feePayer.publicKey,
    recentBlockhash: BLOCKHASH,
    instructions: [
      SystemProgram.transfer({
        fromPubkey: owner.publicKey,
        toPubkey: new PublicKey(BLOCKHASH),
        lamports: 1,
      }),
    ],
  }).compileToV0Message();
  return new VersionedTransaction(message);
}

function toBase64(tx: VersionedTransaction): string {
  return Buffer.from(tx.serialize()).toString('base64');
}

function fromBase64(value: string): VersionedTransaction {
  return VersionedTransaction.deserialize(
    Uint8Array.from(Buffer.from(value, 'base64')),
  );
}

function emptySlots(tx: VersionedTransaction): number {
  return tx.signatures.filter((s) => s.every((b) => b === 0)).length;
}

describe('assertOwnerSlotOnly', () => {
  it('accepts the single slot Turbo leaves after fee-payer signing', () => {
    expect(() => assertOwnerSlotOnly(1)).not.toThrow();
  });

  it('refuses an already-signed action and points at the status check', () => {
    expect(() => assertOwnerSlotOnly(0)).toThrow(/already been signed/);
  });

  it('refuses a transaction wanting signers we cannot supply', () => {
    expect(() => assertOwnerSlotOnly(2)).toThrow(/2 more signatures/);
  });
});

describe('browserArNSOwnerSigner', () => {
  const owner = Keypair.generate();
  const feePayer = Keypair.generate();

  function prepared() {
    const tx = buildTransaction(feePayer, owner);
    tx.sign([feePayer]);
    return tx;
  }

  function signerFor(
    signTransaction: (tx: VersionedTransaction) => Promise<VersionedTransaction>,
  ) {
    return browserArNSOwnerSigner({
      address: owner.publicKey.toBase58(),
      signTransaction,
      signMessage: async (m) => m,
    });
  }

  it('reports the owner address the ANT will be minted to', () => {
    expect(signerFor(async (t) => t).getAddress()).toBe(
      owner.publicKey.toBase58(),
    );
  });

  it("preserves Turbo's fee-payer signature through the round trip", async () => {
    const turboSigned = prepared();
    const feePayerSignature = Buffer.from(turboSigned.signatures[0]);

    const result = await signerFor(async (tx) => {
      tx.sign([owner]);
      return tx;
    }).signTransaction(toBase64(turboSigned));

    const returned = fromBase64(result);
    // That signature covers these exact bytes — rebuilding the transaction is
    // what invalidates it, and the rejection happens on chain, not here.
    expect(Buffer.from(returned.signatures[0])).toEqual(feePayerSignature);
    expect(emptySlots(returned)).toBe(0);
  });

  it('serializes what the wallet returned, not what it was given', async () => {
    // Adapters that return a fresh object rather than signing in place would
    // otherwise round-trip an unsigned transaction.
    const result = await signerFor(async (tx) => {
      const fresh = VersionedTransaction.deserialize(tx.serialize());
      fresh.sign([owner]);
      return fresh;
    }).signTransaction(toBase64(prepared()));

    expect(emptySlots(fromBase64(result))).toBe(0);
  });

  it('never opens the wallet when the slot assertion fails', async () => {
    const fullySigned = buildTransaction(feePayer, owner);
    fullySigned.sign([feePayer, owner]);
    const signTransaction = vi.fn();

    await expect(
      signerFor(signTransaction).signTransaction(toBase64(fullySigned)),
    ).rejects.toThrow(/already been signed/);
    expect(signTransaction).not.toHaveBeenCalled();
  });

  it('passes messages straight to the wallet for the owner proof', async () => {
    const signMessage = vi.fn(async () => Uint8Array.from([1, 2, 3]));
    const signer = browserArNSOwnerSigner({
      address: owner.publicKey.toBase58(),
      signTransaction: async (t) => t,
      signMessage,
    });

    const message = Uint8Array.from([9, 9]);
    await expect(signer.signMessage(message)).resolves.toEqual(
      Uint8Array.from([1, 2, 3]),
    );
    // The SDK builds the canonical string; console only holds the key.
    expect(signMessage).toHaveBeenCalledWith(message);
  });
});

describe('signMessage across adapter shapes', () => {
  const address = Keypair.generate().publicKey.toBase58();
  const raw = Uint8Array.from([7, 7, 7]);

  it('passes raw signature bytes straight through', async () => {
    const signer = browserArNSOwnerSigner({
      address,
      signTransaction: async (t) => t,
      signMessage: async () => raw,
    });
    await expect(signer.signMessage(Uint8Array.from([1]))).resolves.toEqual(raw);
  });

  it('unwraps adapters that return { signature }', async () => {
    // Handing the wrapper object to the SDK produces a malformed signature and
    // a 401 that reads to the user like they connected the wrong wallet.
    const signer = browserArNSOwnerSigner({
      address,
      signTransaction: async (t) => t,
      signMessage: async () => ({ signature: raw }),
    });
    await expect(signer.signMessage(Uint8Array.from([1]))).resolves.toEqual(raw);
  });
});

describe('signAsFirstSigner (Phantom signs before Turbo)', () => {
  const feePayer = Keypair.generate();
  const mint = Keypair.generate();
  const owner = Keypair.generate();

  /** Shaped like a sponsored buy: Turbo fee payer, a mint key, the owner. */
  function turboPresignedBuy() {
    const message = new TransactionMessage({
      payerKey: feePayer.publicKey,
      recentBlockhash: BLOCKHASH,
      instructions: [
        SystemProgram.transfer({
          fromPubkey: owner.publicKey,
          toPubkey: mint.publicKey,
          lamports: 1,
        }),
        SystemProgram.transfer({
          fromPubkey: mint.publicKey,
          toPubkey: feePayer.publicKey,
          lamports: 1,
        }),
      ],
    }).compileToV0Message();
    const tx = new VersionedTransaction(message);
    tx.sign([feePayer, mint]);
    return tx;
  }

  /** Independent ed25519 check, via node's crypto rather than web3.js. */
  function verifies(tx: VersionedTransaction, index: number): boolean {
    const key = createPublicKey({
      key: {
        kty: 'OKP',
        crv: 'Ed25519',
        x: Buffer.from(tx.message.staticAccountKeys[index].toBytes()).toString(
          'base64url',
        ),
      },
      format: 'jwk',
    });
    return verify(
      null,
      Buffer.from(tx.message.serialize()),
      key,
      Buffer.from(tx.signatures[index]),
    );
  }

  const ownerAddress = owner.publicKey.toBase58();
  const phantom = async (tx: VersionedTransaction) => {
    tx.sign([owner]);
    return tx;
  };

  it('shows the wallet a transaction nobody has signed yet', async () => {
    let seen: Uint8Array[] = [];
    await signAsFirstSigner(turboPresignedBuy(), ownerAddress, async (tx) => {
      seen = tx.signatures.map((s) => Uint8Array.from(s));
      return phantom(tx);
    });
    expect(seen).toHaveLength(3);
    expect(seen.every((s) => s.every((b) => b === 0))).toBe(true);
  });

  it('returns a transaction whose every signature verifies', async () => {
    const result = await signAsFirstSigner(
      turboPresignedBuy(),
      ownerAddress,
      phantom,
    );
    expect([0, 1, 2].map((i) => verifies(result, i))).toEqual([
      true,
      true,
      true,
    ]);
  });

  it('puts back the exact signatures Turbo attached', async () => {
    const original = turboPresignedBuy();
    const turboSignatures = original.signatures.map((s) => Buffer.from(s));
    const result = await signAsFirstSigner(original, ownerAddress, phantom);
    const ownerIndex = result.message.staticAccountKeys.findIndex((k) =>
      k.equals(owner.publicKey),
    );
    result.signatures.forEach((sig, i) => {
      if (i !== ownerIndex) expect(Buffer.from(sig)).toEqual(turboSignatures[i]);
    });
  });

  it('produces the same bytes as signing in the old order', async () => {
    const oldOrder = turboPresignedBuy();
    oldOrder.sign([owner]);
    const newOrder = await signAsFirstSigner(
      turboPresignedBuy(),
      ownerAddress,
      phantom,
    );
    // ed25519 is deterministic, so the two serializations must match exactly.
    expect(Buffer.from(newOrder.serialize())).toEqual(
      Buffer.from(oldOrder.serialize()),
    );
  });

  it('works with a wallet that returns a fresh transaction', async () => {
    const result = await signAsFirstSigner(
      turboPresignedBuy(),
      ownerAddress,
      async (tx) => {
        const fresh = VersionedTransaction.deserialize(tx.serialize());
        fresh.sign([owner]);
        return fresh;
      },
    );
    expect([0, 1, 2].every((i) => verifies(result, i))).toBe(true);
  });

  it('refuses a wallet that rewrote the message', async () => {
    const rewritten = new TransactionMessage({
      payerKey: feePayer.publicKey,
      recentBlockhash: 'GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EittNR1W',
      instructions: [
        SystemProgram.transfer({
          fromPubkey: owner.publicKey,
          toPubkey: mint.publicKey,
          lamports: 1,
        }),
        SystemProgram.transfer({
          fromPubkey: mint.publicKey,
          toPubkey: feePayer.publicKey,
          lamports: 1,
        }),
      ],
    }).compileToV0Message();
    await expect(
      signAsFirstSigner(turboPresignedBuy(), ownerAddress, async () => {
        const tx = new VersionedTransaction(rewritten);
        tx.sign([owner]);
        return tx;
      }),
    ).rejects.toThrow(WALLET_CHANGED_TRANSACTION_MESSAGE);
  });

  it('refuses a wallet that returned it unsigned', async () => {
    await expect(
      signAsFirstSigner(turboPresignedBuy(), ownerAddress, async (tx) => tx),
    ).rejects.toThrow(/without signing/);
  });

  it('never opens the wallet for a transaction the owner does not sign', async () => {
    const signTransaction = vi.fn();
    await expect(
      signAsFirstSigner(
        turboPresignedBuy(),
        Keypair.generate().publicKey.toBase58(),
        signTransaction,
      ),
    ).rejects.toThrow(/not addressed to your wallet/);
    expect(signTransaction).not.toHaveBeenCalled();
  });
});

describe('browserArNSOwnerSigner sign order switch', () => {
  const feePayer = Keypair.generate();
  const owner = Keypair.generate();

  function presigned() {
    const tx = buildTransaction(feePayer, owner);
    tx.sign([feePayer]);
    return tx;
  }

  function capture() {
    const seen: { emptySlots: number }[] = [];
    const signer = browserArNSOwnerSigner({
      address: owner.publicKey.toBase58(),
      signTransaction: async (tx) => {
        seen.push({ emptySlots: emptySlots(tx) });
        tx.sign([owner]);
        return tx;
      },
      signMessage: async (m) => m,
    });
    return { seen, signer };
  }

  it('by default hands the wallet an unsigned transaction', async () => {
    const { seen, signer } = capture();
    const result = await signer.signTransaction(toBase64(presigned()));
    expect(seen).toEqual([{ emptySlots: 2 }]);
    expect(emptySlots(fromBase64(result))).toBe(0);
  });

  it('in a tab opened with ?sign-order=old, hands over the presigned transaction', async () => {
    const store = new Map([[SIGN_ORDER_SESSION_KEY, 'old']]);
    vi.stubGlobal('sessionStorage', {
      getItem: (k: string) => store.get(k) ?? null,
    });
    try {
      const { seen, signer } = capture();
      await signer.signTransaction(toBase64(presigned()));
      expect(seen).toEqual([{ emptySlots: 1 }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
